Real `EXPLAIN` output captured from ClickHouse 26.11.6.4.

Tables: `plan_demo(id UInt64, k UInt32, v Float64)` ORDER BY id, 5M rows; `dim(k UInt32, name String)`, 1000 rows.

- `agg.*`: `SELECT k, count(), avg(v) FROM plan_demo WHERE id > 1000000 GROUP BY k ORDER BY k`
- `join.*`: `SELECT d.name, count(), sum(p.v) FROM plan_demo p JOIN dim d ON p.k = d.k WHERE p.id < 2000000 GROUP BY d.name ORDER BY 2 DESC LIMIT 10`

Commands: `EXPLAIN PIPELINE graph=1, compact=0 ...` (.dot), `EXPLAIN PLAN json=1, indexes=1, actions=1 ... FORMAT TSVRaw` (.json), `EXPLAIN PLAN indexes=1 ...` (.txt).
