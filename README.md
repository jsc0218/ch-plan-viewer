# ch-plan-viewer

Paste ClickHouse `EXPLAIN` output, get a picture. Static page, no server, nothing uploaded.

**Live: https://jsc0218.github.io/ch-plan-viewer/**

Or open `index.html` directly in a browser (or serve the folder with any static host). The page has a "Try it yourself" section with copyable SQL (demo data plus the three `EXPLAIN` commands), and example buttons that work without a ClickHouse server.

## What it reads

| Paste | Command | Shown as |
|---|---|---|
| Pipeline | `EXPLAIN PIPELINE graph=1, compact=0 ...` | Graph with parallel lanes collapsed to `Name ×N` (nodes with the same name and the same inputs merge; separate branches stay separate). Fits the page width; click the graph for full size |
| Plan JSON | `EXPLAIN PLAN json=1, indexes=1 ... FORMAT TSVRaw` | Node cards with a granule pruning bar on scans |
| Plan text | `EXPLAIN PLAN indexes=1 ...` | Same cards as JSON |

Use `FORMAT TSVRaw` for the JSON form, otherwise the output is escaped and will not parse.

```bash
clickhouse-client -q "EXPLAIN PLAN json=1, indexes=1 SELECT ... FORMAT TSVRaw" | pbcopy
```

## Hints

- Scans of 10+ granules that read 90% or more are flagged as barely pruned, but only when the query has a filter (a `WHERE`/`PREWHERE` on the scan, or a non-trivial key condition). Unfiltered full scans are expected and not flagged.
- Pipelines with every stage one lane wide are flagged as single-threaded.
- `Resize` and single-lane stages between parallel ones get a neutral note; these are often expected.

## Share link

"Copy share link" stores the (compressed) plan in the URL fragment. The fragment is never sent to a server, but anyone with the link can read the plan.

## Scope

Tested with ClickHouse 26.11 only, on: aggregate, join, subquery, CTE, UNION, window, `FINAL`, projection, `ARRAY JOIN`, `DISTINCT`, Distributed, point lookup, and non-key filter queries. Unknown fields are shown as raw key/values. Fixtures in `fixtures/` are real output (queries listed in `fixtures/README.md`); `npm test` parses all of them and checks that the text and JSON plans agree.

Known limits: the text plan hides `Expression` steps unless you use `actions=1`, so text and JSON trees differ in node count (scans and pruning match). Regenerate the page's built-in examples with `npm run examples`.

## License

MIT. Viz.js is vendored under its own MIT license.
