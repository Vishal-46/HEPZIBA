---
name: full-spectrum-audit
description: Performs a comprehensive 11-dimension code audit covering Security, Supply Chain, Business Logic, Concurrency, Data Integrity, Performance, Resilience, Observability, Architecture, Testability, and Frontend/PWA UX. Trigger when asked to audit, review, harden, or analyze a codebase or PR.
---

# Full-Spectrum 11-Dimension Code Audit

Execute this audit systematically. **Do not load all reference files blindly if auditing a narrow target**—select only the modules matching the code under review, or run sequentially across all 5 modules for a full repository audit.

## Routing Rules (Load Reference Files on Demand)
1. **Always Load:**
   - `references/01-security-and-supply-chain.md` (Dimensions 1 & 2)
   - `references/02-business-logic-and-concurrency.md` (Dimensions 3 & 4)
2. **Load for Backend, APIs, Workers & Database Layers:**
   - `references/03-data-and-performance.md` (Dimensions 5 & 6)
   - `references/04-resilience-and-observability.md` (Dimensions 7 & 8)
3. **Load for Refactoring, PR Gates, or Frontend/PWA:**
   - `references/05-architecture-testing-and-ux.md` (Dimensions 9, 10 & 11)

## Execution Protocol
1. **Trace Data Flow:** Map entry points (routes, webhooks, jobs, UI events) to sinks (DB, external APIs, storage, responses).
2. **Verify Cross-File Invariants:** Check middleware, shared utilities, and schema definitions rather than reviewing files in isolation.
3. **Filter False Positives:** Confirm whether upstream validation or database constraints already mitigate a suspected issue before reporting it.

## Output Format
Group findings by severity (**Critical**, **High**, **Medium**, **Low**). Use this exact template:

### `[SEVERITY] [Dimension Name] Concise Issue Title`
- **Location:** `path/to/file.ext:LineNumber`
- **Root Cause:** Technical explanation of the flaw and data flow.
- **Exploit / Failure Scenario:** Step-by-step abuse vector or production failure mode.
- **Remediation:** Drop-in, production-ready code fix.
