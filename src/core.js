/* Parsers for ClickHouse EXPLAIN output. Works in the browser (window.CHPV) and Node (module.exports). */
(function (root) {
  'use strict';

  function detect(text) {
    const t = text.trim();
    if (/^(strict\s+)?(di)?graph\b/.test(t)) return 'dot';
    if (/^[\[{]/.test(t)) return 'json';
    return 'text';
  }

  // ---- EXPLAIN PLAN json=1 -------------------------------------------------

  // Reduce an Indexes array to one pruning summary: first Initial -> last Selected.
  function pruning(indexes) {
    if (!Array.isArray(indexes) || !indexes.length) return null;
    const first = indexes[0], last = indexes[indexes.length - 1];
    if (first['Initial Granules'] == null || last['Selected Granules'] == null) return null;
    return {
      initial: first['Initial Granules'],
      selected: last['Selected Granules'],
      initialParts: first['Initial Parts'],
      selectedParts: last['Selected Parts'],
      steps: indexes.map(i => ({
        type: i.Type, keys: i.Keys, name: i.Name, condition: i.Condition,
        initial: i['Initial Granules'], selected: i['Selected Granules'],
      })),
    };
  }

  function jsonNode(n) {
    const skip = new Set(['Plans', 'Node Type', 'Node Id', 'Description', 'Indexes', 'Expression']);
    const props = {};
    for (const [k, v] of Object.entries(n)) if (!skip.has(k)) props[k] = v;
    return {
      type: n['Node Type'] || '?',
      id: n['Node Id'],
      desc: n.Description || '',
      props,
      prune: pruning(n.Indexes),
      children: (n.Plans || []).map(jsonNode),
    };
  }

  function parseJsonPlan(text) {
    let j = JSON.parse(text);
    if (Array.isArray(j)) j = j[0];
    return jsonNode(j.Plan || j);
  }

  // ---- default text plan (box-drawing) -------------------------------------

  function parseTextPlan(text) {
    const lines = text.replace(/\r/g, '').split('\n');
    const header = [];
    const root = { type: '', desc: '', props: {}, details: [], children: [], depth: -1 };
    const stack = [root];
    let seenNode = false;
    for (const raw of lines) {
      if (!raw.trim()) continue;
      const m = raw.match(/^((?:[│ ]  )*)[└├]──(.*)$/);
      let label = null, depth = 0;
      if (m) { label = m[2]; depth = m[1].length / 3 + 1; }
      else if (!seenNode && /^\S/.test(raw) && !/^Output:/.test(raw)) { label = raw; depth = 0; }
      if (label != null) {
        seenNode = true;
        const nm = label.trim().match(/^([^(]+?)(?:\s*\((.*)\))?$/);
        const node = { type: (nm ? nm[1] : label).trim(), desc: nm && nm[2] || '', props: {}, details: [], children: [], depth };
        while (stack[stack.length - 1].depth >= depth) stack.pop();
        stack[stack.length - 1].children.push(node);
        stack.push(node);
      } else if (!seenNode) {
        header.push(raw.trim());
      } else {
        const d = raw.replace(/^[│ ]*/, '');
        if (d.trim()) stack[stack.length - 1].details.push(d.replace(/\s+$/, ''));
      }
    }
    const top = root.children[0] || null;
    if (top) top.header = header;
    return top && textFinish(top);
  }

  // Turn detail lines into props; pull "Granules: a/b" into a pruning summary.
  function textFinish(n) {
    const gran = [], parts = [];
    for (const d of n.details) {
      const kv = d.match(/^\s*([^:]+):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].trim(), val = kv[2].trim();
      const frac = val.match(/^(\d+)\s*\/\s*(\d+)$/);
      if (key === 'Granules' && frac) gran.push({ selected: +frac[1], initial: +frac[2] });
      else if (key === 'Parts' && frac) parts.push({ selected: +frac[1], initial: +frac[2] });
      else if (val && n.props[key] === undefined) n.props[key] = val;
    }
    // One "a/b" per index step: overall pruning is first step's initial -> last step's selected.
    n.prune = gran.length ? {
      initial: gran[0].initial, selected: gran[gran.length - 1].selected,
      initialParts: parts.length ? parts[0].initial : undefined,
      selectedParts: parts.length ? parts[parts.length - 1].selected : undefined,
      steps: [],
    } : null;
    n.children = n.children.map(textFinish);
    delete n.details; delete n.depth;
    return n;
  }

  function parsePlan(text) {
    return detect(text) === 'json' ? parseJsonPlan(text) : parseTextPlan(text);
  }

  // ---- EXPLAIN PIPELINE graph=1 --------------------------------------------

  const NODE_RE = /^\s*(n\d+)\s*\[label="((?:[^"\\]|\\.)*)"/;
  const EDGE_RE = /^\s*(n\d+)\s*->\s*(n\d+)/;

  function parsePipeline(dot) {
    const nodes = new Map(), edges = [];
    for (const line of dot.split('\n')) {
      let m = line.match(NODE_RE);
      if (m) { nodes.set(m[1], { id: m[1], label: m[2] }); continue; }
      m = line.match(EDGE_RE);
      if (m) edges.push([m[1], m[2]]);
    }
    return { nodes, edges };
  }

  // "ExpressionTransform_12" -> "ExpressionTransform"; "MergeTreeSelect(pool: ReadPool)_0" keeps the "(...)";
  // "FilterSortedStreamByRange_4:filter values in (...)" -> "FilterSortedStreamByRange" (id and detail dropped).
  function baseName(label) { return label.replace(/_\d+(:.*)?$/, ''); }

  // Collapse parallel lanes: same base name at the same topological depth become one "xN" node.
  function collapsePipeline(p) {
    const preds = new Map(), succs = new Map();
    for (const id of p.nodes.keys()) { preds.set(id, []); succs.set(id, []); }
    for (const [a, b] of p.edges) { if (preds.has(b) && succs.has(a)) { preds.get(b).push(a); succs.get(a).push(b); } }
    const depth = new Map();
    const visit = id => {
      if (depth.has(id)) return depth.get(id);
      depth.set(id, 0); // guards cycles
      const d = preds.get(id).reduce((m, x) => Math.max(m, visit(x) + 1), 0);
      depth.set(id, d); return d;
    };
    for (const id of p.nodes.keys()) visit(id);

    // Group nodes that have the same name AND the same set of predecessor groups, processed in
    // topological order. Parallel lanes of one branch collapse; separate branches stay separate.
    const groups = new Map(), of = new Map();
    const order = [...p.nodes.values()].sort((a, b) => depth.get(a.id) - depth.get(b.id));
    for (const n of order) {
      const predKeys = [...new Set(preds.get(n.id).map(x => of.get(x)))].sort();
      const key = baseName(n.label) + '|' + predKeys.join(',');
      if (!groups.has(key)) groups.set(key, { key, name: baseName(n.label), depth: depth.get(n.id), count: 0, members: [] });
      const g = groups.get(key); g.count++; g.members.push(n.id); of.set(n.id, key);
    }
    const eset = new Map();
    for (const g of groups.values()) { g.inDeg = 0; g.outDeg = 0; }
    for (const [a, b] of p.edges) {
      if (!of.has(a) || !of.has(b)) continue;
      groups.get(of.get(a)).outDeg++; groups.get(of.get(b)).inDeg++;
      const k = of.get(a) + '>' + of.get(b);
      const e = eset.get(k) || { from: of.get(a), to: of.get(b), count: 0 };
      e.count++; eset.set(k, e);
    }
    return { groups: [...groups.values()], edges: [...eset.values()] };
  }

  function collapsedToDot(c) {
    const q = s => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    const ids = new Map(c.groups.map((g, i) => [g.key, 'g' + i]));
    const out = ['digraph {', '  rankdir="LR";', '  node [shape=rect, style="rounded,filled", fillcolor="#eef3ff", color="#6a8bbf"];'];
    for (const g of c.groups) {
      const hot = g.bottleneck ? ', fillcolor="#ffe3e0", color="#c0392b"' : '';
      out.push(`  ${ids.get(g.key)} [label=${q(g.count > 1 ? g.name + ' ×' + g.count : g.name)}${hot}];`);
    }
    for (const e of c.edges) out.push(`  ${ids.get(e.from)} -> ${ids.get(e.to)}${e.count > 1 ? ` [label="${e.count}"]` : ''};`);
    out.push('}');
    return out.join('\n');
  }

  // Parallelism hints. A "serial" group is single-lane while the pipeline is wide on both sides.
  function pipelineHints(c) {
    const hints = [];
    const maxW = Math.max(1, ...c.groups.map(g => g.count));
    const byDepth = new Map();
    for (const g of c.groups) byDepth.set(g.depth, Math.max(byDepth.get(g.depth) || 0, g.count));
    const depths = [...byDepth.keys()].sort((a, b) => a - b);
    const first = depths[0], last = depths[depths.length - 1];
    const serial = [];
    for (const g of c.groups) {
      const before = depths.filter(d => d < g.depth).some(d => byDepth.get(d) > 1);
      const after = depths.filter(d => d > g.depth).some(d => byDepth.get(d) > 1);
      if (g.count === 1 && g.inDeg === 1 && g.outDeg === 1 && before && after && g.depth !== first && g.depth !== last) serial.push(g.name);
      else if (g.count === 1 && g.inDeg > 1 && g.outDeg > 1) {
        hints.push({ level: 'info', text: `${g.name} redistributes ${g.inDeg} inputs to ${g.outDeg} outputs.` });
      }
    }
    if (serial.length) hints.push({ level: 'info', text: `Single-lane stages between parallel ones: ${[...new Set(serial)].join(', ')}. This is often expected (join build side, final merge); check if it dominates runtime.` });
    if (maxW === 1) hints.push({ level: 'warn', text: 'Pipeline is single-threaded (every stage has width 1).' });
    return hints;
  }

  // ---- plan hints ----------------------------------------------------------

  // A scan "has a filter" if a Filter node reaches it through only Expression/Filter nodes,
  // or it has a Prewhere, or its primary key condition is not the trivial "true".
  function scanFiltered(n, filterAbove) {
    if (filterAbove) return true;
    if (Object.keys(n.props).some(k => /^Prewhere/i.test(k))) return true;
    const conds = (n.prune && n.prune.steps || []).map(x => x.condition);
    if (n.props.Condition !== undefined) conds.push(n.props.Condition);
    return conds.some(c => c != null && String(c).trim() !== 'true');
  }

  function planHints(tree) {
    const hints = [];
    (function walk(n, filterAbove) {
      if (/^ReadFromMergeTree/.test(n.type) && n.prune && n.prune.initial >= 10 && scanFiltered(n, filterAbove)) {
        const pct = 100 * n.prune.selected / n.prune.initial;
        if (pct >= 90) hints.push({ level: 'warn', text: `${n.desc || n.type}: reads ${n.prune.selected}/${n.prune.initial} granules (${pct.toFixed(0)}%) despite a filter; the primary key is not helping.` });
      }
      const next = n.type === 'Filter' ? true : (n.type === 'Expression' ? filterAbove : false);
      n.children.forEach(c => walk(c, next));
    })(tree, false);
    return hints;
  }

  const api = { detect, parsePlan, parseJsonPlan, parseTextPlan, parsePipeline, collapsePipeline, collapsedToDot, pipelineHints, planHints, baseName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CHPV = api;
})(typeof window !== 'undefined' ? window : globalThis);
