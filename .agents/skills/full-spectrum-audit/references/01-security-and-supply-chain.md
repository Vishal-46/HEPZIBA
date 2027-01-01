# Module 1: Security & Supply Chain (Dimensions 1 & 2)

## Dimension 1: Application Security & Trust Boundaries
- **Authentication & Sessions:** Verify JWT signature/expiry checks, secure cookie flags (`HttpOnly`, `Secure`, `SameSite`), OAuth `state` CSRF validation, and strict `redirect_uri` allowlisting.
- **Authorization (BOLA / IDOR / BFLA):** Confirm every resource read/write checks ownership (`resource.ownerId === req.user.id`) or RBAC permissions, not just valid login.
- **Injection & Input Validation:** Verify strict schema validation (type, bounds, integer limits, regex) at boundaries. Flag raw SQL concatenation, NoSQL operator injection (`$where`, unvalidated objects), and command injection.
- **SSRF & Outbound Calls:** Flag user-controlled URLs passed to HTTP clients without domain allowlists and private IP blocking (`127.0.0.1`, `169.254.169.254`, RFC1918).
- **Data Exposure:** Ensure responses strip password hashes, internal flags, and cross-tenant PII. Flag stack traces leaked in production error responses.

## Dimension 2: Dependency, Supply Chain & License Risk
- **Vulnerable & Abandoned Packages:** Flag unmaintained libraries, known CVEs, and redundant packages performing identical tasks.
- **Lockfile & Build Integrity:** Verify deterministic lockfiles are committed, versions are pinned safely, and post-install scripts do not execute untrusted remote code.
- **Secrets Hygiene:** Scan for hardcoded API keys, tokens, private keys, or default fallback secrets in code and config files.
