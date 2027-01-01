# Module 3: Data Integrity & Performance (Dimensions 5 & 6)

## Dimension 5: Data Integrity, Migrations & Schema Safety
- **Zero-Downtime Migrations:** Flag table-locking DDL (`ALTER TABLE` without `CONCURRENTLY` on large tables, dropping columns still read by active code).
- **Transaction Boundaries:** Ensure multi-table writes or DB + external API operations use atomic transactions, transactional outboxes, or compensating rollbacks.
- **Database Constraints:** Verify uniqueness, foreign keys, and `NOT NULL` constraints are enforced at the DB schema level, not solely in app code.

## Dimension 6: Performance & Resource Optimization
- **Query Efficiency:** Flag `N+1` queries inside loops, missing indexes on `WHERE`/`JOIN`/`ORDER BY` columns, and unbounded `SELECT *` queries lacking pagination/limits.
- **Async & Event Loop Blocking:** Identify synchronous I/O, CPU-heavy loops on the main thread, and sequential `await` calls that can run via `Promise.all` / `asyncio.gather`.
- **Memory & Payload Management:** Flag large files/exports buffered completely in memory instead of streamed, missing caching on hot read paths, and missing rate limits on expensive endpoints.
