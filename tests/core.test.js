const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../src/core.js');

const fx = f => fs.readFileSync(path.join(__dirname, '..', 'fixtures', f), 'utf8');
const find = (n, t) => n.type === t ? n : n.children.map(c => find(c, t)).find(Boolean);

test('detect formats', () => {
  assert.equal(C.detect(fx('agg.pipeline.dot')), 'dot');
  assert.equal(C.detect(fx('agg.plan.json')), 'json');
  assert.equal(C.detect(fx('agg.plan.txt')), 'text');
});

test('json plan tree and granule pruning', () => {
  const t = C.parsePlan(fx('agg.plan.json'));
  assert.equal(t.type, 'Expression');
  const scan = find(t, 'ReadFromMergeTree');
  assert.equal(scan.desc, 'default.plan_demo');
  assert.equal(scan.prune.initial, 612);
  assert.equal(scan.prune.selected, 490);
});

test('json join plan keeps both scans', () => {
  const t = C.parsePlan(fx('join.plan.json'));
  const join = find(t, 'Join');
  assert.ok(join);
  assert.equal(join.props.Type, 'INNER');
  const scans = [];
  (function w(n) { if (n.type === 'ReadFromMergeTree') scans.push(n); n.children.forEach(w); })(t);
  assert.deepEqual(scans.map(s => s.desc).sort(), ['default.dim', 'default.plan_demo']);
});

test('text plan matches json plan shape and pruning', () => {
  const t = C.parsePlan(fx('agg.plan.txt'));
  assert.equal(t.type, 'Sorting');
  const agg = find(t, 'Aggregating');
  assert.ok(agg);
  assert.equal(agg.props.Keys, 'k');
  const scan = find(t, 'ReadFromMergeTree');
  assert.equal(scan.desc, 'default.plan_demo');
  assert.equal(scan.prune.initial, 612);
  assert.equal(scan.prune.selected, 490);
  assert.deepEqual(t.header, ['Output: k, count(), avg(v)']);
});

test('text join plan parses two scans', () => {
  const t = C.parsePlan(fx('join.plan.txt'));
  const scans = [];
  (function w(n) { if (n.type === 'ReadFromMergeTree') scans.push(n.desc); n.children.forEach(w); })(t);
  assert.deepEqual(scans.sort(), ['default.dim', 'default.plan_demo']);
});

test('pipeline parses all nodes and edges', () => {
  const p = C.parsePipeline(fx('agg.pipeline.dot'));
  assert.equal(p.nodes.size, 83);
  assert.ok(p.edges.length > 80);
});

test('pipeline collapse groups parallel lanes', () => {
  const c = C.collapsePipeline(C.parsePipeline(fx('agg.pipeline.dot')));
  assert.ok(c.groups.length < 20, 'collapsed to few groups, got ' + c.groups.length);
  const scan = c.groups.find(g => g.name.startsWith('MergeTreeSelect'));
  assert.equal(scan.count, 10);
  const total = c.groups.reduce((s, g) => s + g.count, 0);
  assert.equal(total, 83);
});

test('pipeline hints describe Resize without a false warning', () => {
  const c = C.collapsePipeline(C.parsePipeline(fx('agg.pipeline.dot')));
  const hints = C.pipelineHints(c);
  assert.ok(hints.some(h => /Resize redistributes 10 inputs to 10 outputs/.test(h.text)));
  assert.ok(hints.every(h => h.level !== 'warn'), 'agg pipeline is parallel; no warnings expected');
  const dot = C.collapsedToDot(c);
  assert.match(dot, /^digraph/);
  assert.match(dot, /×10/);
});

test('plan hints stay quiet when pruning is good', () => {
  const t = C.parsePlan(fx('join.plan.json'));
  assert.ok(C.planHints(t).every(h => !/little index pruning/.test(h.text)));
});

test('plan hints warn when a large scan prunes nothing', () => {
  const t = C.parsePlan(fx('agg.plan.json'));
  // agg query reads 490/612 granules (80%), below the 90% threshold
  assert.equal(C.planHints(t).length, 0);
  const scan = { type: 'ReadFromMergeTree', desc: 'default.t', props: {}, children: [], prune: { initial: 100, selected: 100 } };
  assert.equal(C.planHints(scan).length, 0, 'no filter: reading everything is expected');
  const filtered = { type: 'Filter', desc: '', props: {}, prune: null, children: [scan] };
  assert.equal(C.planHints(filtered).length, 1);
});

test('join pipeline collapses and renders to dot', () => {
  const p = C.parsePipeline(fx('join.pipeline.dot'));
  const c = C.collapsePipeline(p);
  assert.equal(c.groups.reduce((s, g) => s + g.count, 0), p.nodes.size);
  assert.ok(c.groups.length < p.nodes.size / 2);
  C.pipelineHints(c);
  assert.match(C.collapsedToDot(c), /JoiningTransform/);
});

const names = [...new Set(fs.readdirSync(path.join(__dirname, '..', 'fixtures')).filter(f => /\.plan\.json$/.test(f)).map(f => f.split('.')[0]))];
const scanList = n => (/^ReadFrom/.test(n.type) ? [[n.desc, n.prune && n.prune.selected + '/' + n.prune.initial]] : []).concat(n.children.flatMap(scanList));

for (const nm of names) {
  test(`fixture ${nm}: json and text agree on scans, pipeline totals add up`, () => {
    const j = C.parsePlan(fx(nm + '.plan.json'));
    const t = C.parsePlan(fx(nm + '.plan.txt'));
    assert.deepEqual(scanList(t), scanList(j));
    const p = C.parsePipeline(fx(nm + '.pipeline.dot'));
    const c = C.collapsePipeline(p);
    assert.equal(c.groups.reduce((s, g) => s + g.count, 0), p.nodes.size);
    assert.match(C.collapsedToDot(c), /^digraph/);
    assert.deepEqual(C.planHints(t).map(h => h.level), C.planHints(j).map(h => h.level));
  });
}

test('hint fires for a filter on a non-key column, in both formats', () => {
  for (const f of ['nonkey.plan.json', 'nonkey.plan.txt']) {
    const h = C.planHints(C.parsePlan(fx(f)));
    assert.equal(h.length, 1, f);
    assert.match(h[0].text, /despite a filter/);
  }
});

test('hint stays quiet for unfiltered full scans (subquery, cte)', () => {
  for (const f of ['subquery.plan.json', 'subquery.plan.txt', 'cte.plan.json', 'cte.plan.txt'])
    assert.equal(C.planHints(C.parsePlan(fx(f))).length, 0, f);
});

test('projection scan reports the projection name', () => {
  const t = C.parsePlan(fx('projection.plan.json'));
  assert.deepEqual(scanList(t)[0][0], 'p_b');
});

test('join pipeline keeps the two scan branches separate', () => {
  const c = C.collapsePipeline(C.parsePipeline(fx('join.pipeline.dot')));
  const scans = c.groups.filter(g => g.name.startsWith('MergeTreeSelect'));
  assert.deepEqual(scans.map(g => g.count).sort((a, b) => a - b), [1, 10]);
  assert.ok(!c.groups.some(g => g.count === 11), 'no group should merge the 10-lane and 1-lane branches');
});

test('FINAL pipeline: range filters with id:detail suffixes collapse to one group', () => {
  assert.equal(C.baseName('FilterSortedStreamByRange_4:filter values in (-inf, (8192)]'), 'FilterSortedStreamByRange');
  assert.equal(C.baseName('MergeTreeSelect(pool: ReadPool, algorithm: Thread)_0'), 'MergeTreeSelect(pool: ReadPool, algorithm: Thread)');
  const c = C.collapsePipeline(C.parsePipeline(fx('final.pipeline.dot')));
  assert.ok(c.groups.length < 20, 'got ' + c.groups.length + ' groups');
  assert.equal(c.groups.find(g => g.name === 'FilterSortedStreamByRange').count, 14);
});
