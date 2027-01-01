# Module 4: Resilience & Observability (Dimensions 7 & 8)

## Dimension 7: Resilience, Reliability & Fault Tolerance
- **Timeouts & Retries:** Verify all outbound HTTP, DB, and SDK calls configure explicit connect/read timeouts, bounded exponential backoff with jitter, and circuit breakers.
- **Graceful Shutdown:** Check `SIGTERM`/`SIGINT` handlers to confirm HTTP servers stop accepting new traffic and drain active DB/queue operations cleanly.
- **Queue & Worker Safety:** Ensure background jobs handle poison-pill messages via dead-letter queues (DLQs) rather than infinite crash loops.

## Dimension 8: Observability, Logging & Auditability
- **Correlation & Context:** Verify logs propagate `requestId` / `traceId` across async boundaries and external calls.
- **PII & Secret Redaction:** Confirm tokens, passwords, session headers, and sensitive PII are masked before logging or telemetry export.
- **Silent Failures:** Flag empty `catch {}` blocks, swallowed promise rejections, and generic error handlers that discard root-cause error objects.
