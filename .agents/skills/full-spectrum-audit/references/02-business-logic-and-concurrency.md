# Module 2: Business Logic & Concurrency (Dimensions 3 & 4)

## Dimension 3: Business Logic & State Integrity
- **State Machine Bypasses:** Verify multi-step workflows (checkout, onboarding, approvals, resets) enforce strict step transitions server-side. Ensure terminal states (`COMPLETED`, `CANCELLED`, `REFUNDED`) cannot be replayed or rolled back.
- **Numeric & Boundary Abuse:** Check for negative quantities, zero values, integer overflows, and floating-point currency rounding bugs. Ensure pricing, discounts, and roles are computed server-side.
- **Idempotency & Replay:** Verify payment webhooks, callbacks, and state-mutating endpoints enforce idempotency keys to prevent duplicate execution.

## Dimension 4: Concurrency, Distributed State & Thread Safety
- **TOCTOU Race Conditions:** Flag check-then-act patterns (coupon redemption, balance withdrawal, inventory decrement, single-use tokens) lacking DB transactions or row-level locks (`SELECT ... FOR UPDATE`, atomic updates).
- **Shared Mutable State:** Flag module-level variables, global caches, or singleton objects mutated across concurrent async requests.
- **Distributed Locks & Deadlocks:** Verify cron jobs/workers use distributed locks with TTL (`SET NX`) across multi-instance deployments, and multi-row locks acquire resources in a deterministic order.
