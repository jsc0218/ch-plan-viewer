# ch-plan-viewer

Paste ClickHouse `EXPLAIN` output, get a picture. Static page, no server, nothing uploaded.

Open `index.html` directly in a browser (or serve the folder with any static host).

## What it reads

| Paste | Command | Shown as |
|---|---|---|
| Pipeline | `EXPLAIN PIPELINE graph=1, compact=0 ...` | Graph with parallel lanes collapsed to `Name ×N` |
| Plan JSON | `EXPLAIN PLAN json=1, indexes=1 ... FORMAT TSVRaw` | Node cards with a granule pruning bar on scans |
| Plan text | `EXPLAIN PLAN indexes=1 ...` | Same cards as JSON |

Use `FORMAT TSVRaw` for the JSON form, otherwise the output is escaped and will not parse.

```bash
clickhouse-client -q "EXPLAIN PLAN json=1, indexes=1 SELECT ... FORMAT TSVRaw" | pbcopy
```

## Hints

- Scans of 10+ granules that read 90% or more are flagged as barely pruned.
- Pipelines with every stage one lane wide are flagged as single-threaded.
- `Resize` and single-lane stages between parallel ones get a neutral note; these are often expected.

## Share link

"Copy share link" stores the (compressed) plan in the URL fragment. The fragment is never sent to a server, but anyone with the link can read the plan.

## Scope

Tested with ClickHouse 26.11 only. Unknown fields are shown as raw key/values. Fixtures in `fixtures/` are real output; `npm test` parses them. Regenerate the page's built-in examples with `npm run examples`.

## License

MIT. Viz.js is vendored under its own MIT license.
