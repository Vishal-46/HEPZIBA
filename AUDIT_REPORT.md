# HEPZIBA Full-Spectrum Pre-Production Audit Report

**Audit Date:** 2026-12-31  
**Mode:** Read-Only Report (all repository source, config, and uncommitted working-tree files preserved untouched)  
**Subsystems Audited:** `backend` (Node.js/Express 5 + PostgreSQL), `frontend/doctor-admin-web` (React 19 + Vite 8 + TypeScript), `frontend/patient-mobile` (Expo 57 / React Native + Web PWA + Android), and cross-repository schema/CI/supply-chain hygiene.

---

## Executive Summary

| Severity | `backend` | `doctor-admin-web` | `patient-mobile` | Cross-Repo | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Critical** | 0 | 0 | 3 | 0 | **3** |
| **High** | 8 | 6 | 5 | 0 | **19** |
| **Medium** | 11 | 9 | 8 | 1 | **29** |
| **Low** | 5 | 2 | 3 | 0 | **10** |
| **Total** | **24** | **17** | **19** | **1** | **61** |

**Top Pre-Production Blockers:**
1. **Committed/Local Signing & Cloud Secrets (`patient-mobile`):** Two Firebase Admin SDK service-account JSON files (`ServiceAccount.json`, `hepziba.json`), a raw private key in `.env:10`, and an Android release keystore (`hepziba-release.keystore`) alongside plaintext keystore passwords in `android/gradle.properties:64-67` exist inside the frontend workspace without package-level `.gitignore` rules.
2. **OAuth Login CSRF & Token Exposure (`backend` + `patient-mobile`):** `backend/auth/authController.js` falls back to `defaultReturnTo` when OAuth `state` is missing/forged and skips Google `aud` checks when env vars are unset; `frontend/patient-mobile/src/screens/AuthScreen.tsx` accepts arbitrary deep-link/URL `token`/`refresh` parameters without client nonce/PKCE binding.
3. **Auth, Brute-Force & Session Races (`backend` + both frontends):** Serverless `express-rate-limit` uses in-memory storage with no DB-backed OTP attempt cap on 6-digit codes; `/patients/me` and `/doctors/me` allow unverified `email` overwrites without password confirmation; `doctor-admin-web` has a `RequireRole` infinite redirect loop for patient logins plus a refresh-vs-logout race; and `patient-mobile` lacks a cross-tab `navigator.locks` guard for single-use refresh rotation.
4. **Clinical Data & Workflow Integrity (`backend` + `doctor-admin-web`):** `PUT /patients/:id` coerces `null` inputs into `"null"`/`0` and crashes on malformed vitals; `AdminPanel.tsx` prefills the Acceptance message into the `Decline` appointment flow; and Billing search/lookup fails silently beyond the first 50 patients.
5. **Supply-Chain & Transport Security:** High/Critical CVEs exist in `backend` (`nodemailer@8.0.11`), `doctor-admin-web` (16 vulns including `vite@8.3.5` RCE, `cross-spawn`, `axios@1.20.0`, `react-router-dom@7.18.4`), and `patient-mobile` (20 vulns including `cross-spawn`, `node-forge`, `ws`, `zod`, `js-yaml`), compounded by root `.gitignore:21` ignoring all `package-lock.json` files and missing CSP/security headers on both Vercel web deployments.

---

## Scope, Routing & Empirical Verification Summary

### Module Routing Applied
- **`backend` + root ops/schema:** Dimensions 1–10 (`01-security-and-supply-chain.md` through `05-architecture-testing-and-ux.md` excluding mobile/web a11y, except static HTML routes in `backend/app.js`).
- **`frontend/doctor-admin-web`:** Dimensions 1–4, 9–11 + API/resilience/observability boundary checks from Dimensions 5–8.
- **`frontend/patient-mobile`:** Dimensions 1–4, 9–11 + API/resilience/observability/Android/PWA boundary checks from Dimensions 5–8.

### Empirical Verification Results (Read-Only)

| Check | Command | Outcome | Notes |
| --- | --- | --- | --- |
| Backend unit tests | `cd backend && npm run test:unit` | **PASS (54/54)** | `node --test test/*.test.js` (`206.8ms`) |
| Backend `npm test` script | `cd backend && npm test` | **FAIL (exit 1)** | `test:integration` passes dir `test/integration/` without glob on Node `v22.11.0` |
| Backend integration (glob) | `cd backend && node --test --test-concurrency=1 test/integration/*.test.js` | **PASS (167/167)** | Runs against in-process PGlite WASM (`22,771ms`); real Postgres SSL/pooler not executed |
| Doctor/Admin Web TS + Lint | `cd frontend/doctor-admin-web && npx tsc --noEmit -p tsconfig.app.json && npx tsc --noEmit -p tsconfig.node.json && npm run lint` | **PASS (0 errors)** | 0 automated tests exist (`package.json` has no `test` script) |
| Patient Mobile TypeScript | `cd frontend/patient-mobile && npx tsc --noEmit` | **PASS (0 errors)** | 0 automated tests exist (`package.json` has no `test` script) |
| `backend` `npm audit` | `cd backend && npm audit --json` | **4 vulns** | `0 critical`, `1 high`, `3 moderate` (150 deps) |
| `doctor-admin-web` `npm audit` | `cd frontend/doctor-admin-web && npm audit --json` | **16 vulns** | `2 critical`, `4 high`, `10 moderate` (216 deps) |
| `patient-mobile` `npm audit` | `cd frontend/patient-mobile && npm audit --json` | **20 vulns** | `1 critical`, `5 high`, `14 moderate` (565 deps; `react-native-vector-icons` deprecated) |
| Git history secret scan | `git log --all` + `git ls-files` | **Verified** | `.env`, `ServiceAccount.json`, `google-services.json`, `*.keystore`, `hepziba.json` are **not** in git history; `hepziba_backup_20261013.dump` (0 bytes) and `frontend/doctor-admin-web/pid.txt` are tracked in `HEAD` |

---

## Critical

### `[Critical] [Dependency, Supply Chain & License Risk] Patient Mobile: Firebase Admin Service Account Private Keys and Raw Private Key Stored in Frontend Workspace`
- **Location:** `frontend/patient-mobile/ServiceAccount.json:1-13`, `frontend/patient-mobile/hepziba.json:1-13`, `frontend/patient-mobile/.env:10`, `frontend/patient-mobile/.gitignore:31,42-45`
- **Root Cause:** Two complete Firebase Admin SDK service-account credential files (`ServiceAccount.json` for project `hepziba-patient`, `client_email` `firebase-adminsdk-fbsvc@hepziba-patient.iam.gserviceaccount.com`, `private_key_id` prefix `670539...`; and `hepziba.json` for project `hepziba-137bd`, `client_email` `firebase-adminsdk-fbsvc@hepziba-137bd.iam.gserviceaccount.com`, `private_key_id` prefix `beb67a...`) reside directly inside the client-side `frontend/patient-mobile/` workspace alongside a raw `"private_key"` (`-----BEGIN PRIVATE KEY-----... [REDACTED]`) pasted at `.env:10`. In addition, `frontend/patient-mobile/.gitignore` only ignores `.env*.local` (line 31) and lists `hepziba.json` and `google-services.json` (lines 44-45), omitting `.env` and `ServiceAccount.json`—relying solely on the monorepo root `.gitignore`.
- **Exploit / Failure Scenario:** Any developer machine compromise, standalone deployment of `frontend/patient-mobile/`, CI archive, or accidental `git add -f` exposes full Firebase Admin SDK credentials, enabling an attacker to mint arbitrary Firebase tokens, push spoofed notifications, or access/modify Firebase/GCP resources across both projects (`hepziba-patient` and `hepziba-137bd`).
- **Remediation:** Immediately revoke/delete both private keys (`670539...` and `beb67a...`) in Google Cloud IAM / Firebase Console, delete `ServiceAccount.json`, `hepziba.json`, and line 10 from `.env` on disk (moving any required server-side credentials to backend secret management), and harden `frontend/patient-mobile/.gitignore`:
```gitignore
# frontend/patient-mobile/.gitignore
# local env files (never commit .env)
.env
.env.*
!.env.example

# Firebase / GCP secrets (never keep admin keys in frontend)
hepziba.json
ServiceAccount.json
*firebase-adminsdk*.json
google-services.json
```

### `[Critical] [Application Security & Trust Boundaries] Patient Mobile: Plaintext Android Release Keystore Passwords and Signing Keystore Stored Together in Repo Tree`
- **Location:** `frontend/patient-mobile/android/gradle.properties:64-67`, `frontend/patient-mobile/android/app/hepziba-release.keystore`, `frontend/patient-mobile/android/app/build.gradle:107-112`, `frontend/patient-mobile/android/.gitignore:1-19`
- **Root Cause:** `android/gradle.properties:64-67` stores plaintext release signing configuration (`MYAPP_RELEASE_STORE_FILE`, `MYAPP_RELEASE_KEY_ALIAS`, `MYAPP_RELEASE_STORE_PASSWORD=[REDACTED]`, `MYAPP_RELEASE_KEY_PASSWORD=[REDACTED]`) immediately adjacent to the signing keystore `android/app/hepziba-release.keystore` consumed by `android/app/build.gradle:107-112`. Neither `gradle.properties` nor `*.keystore` is excluded by `android/.gitignore`.
- **Exploit / Failure Scenario:** Anyone with read access to the workspace, build container, or backup archive obtains both the release keystore and its plaintext passwords. An attacker can sign malicious Android APKs/AABs with the genuine `com.hepziba.patient` release certificate to pass Play Store/sideload signature checks and steal patient credentials, PHI, and session tokens.
- **Remediation:** Generate a new upload/release keystore outside the repository (using EAS Managed Credentials or a secure CI vault), remove lines 64–67 from `android/gradle.properties`, delete `android/app/hepziba-release.keystore` from the workspace, ignore `*.keystore` in `android/.gitignore`, and read signing secrets from environment variables in `android/app/build.gradle`:
```groovy
// frontend/patient-mobile/android/app/build.gradle
signingConfigs {
    release {
        def storePath = System.getenv("ANDROID_KEYSTORE_PATH") ?: findProperty("MYAPP_RELEASE_STORE_FILE")
        if (storePath) {
            storeFile file(storePath)
            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: findProperty("MYAPP_RELEASE_STORE_PASSWORD")
            keyAlias System.getenv("ANDROID_KEY_ALIAS") ?: findProperty("MYAPP_RELEASE_KEY_ALIAS")
            keyPassword System.getenv("ANDROID_KEY_PASSWORD") ?: findProperty("MYAPP_RELEASE_KEY_PASSWORD")
        }
    }
}
```

### `[Critical] [Application Security & Trust Boundaries] Patient Mobile: Unvalidated OAuth Callback Deep-Link/URL Acceptance Enables Login CSRF and Scheme-Hijacking Session Theft`
- **Location:** `frontend/patient-mobile/src/screens/AuthScreen.tsx:58-108,112-139,256-281`, `frontend/patient-mobile/android/app/src/main/AndroidManifest.xml:27-33`, `backend/auth/authController.js:753-762`
- **Root Cause:** `AuthScreen.tsx:256-281` starts backend-mediated Google OAuth without generating a client-side ephemeral `nonce`/PKCE verifier or checking that a login flow was actually initiated on this client. On return, `handleDeepLink` (`AuthScreen.tsx:58-108`) accepts **any** incoming URL containing `token` or `error` query/hash params (`if (!path.startsWith('auth') && ... && !hasAuthParams) return false;` at line 83) and immediately calls `onLoginSuccess(...)` using attacker-controllable `qp.token`, `qp.refresh`, `qp.id`, `qp.email`, and `qp.role`. Furthermore, `AndroidManifest.xml:31-32` uses unverified custom URI schemes (`patient-mobile://`, `exp+patient-mobile://`) to receive raw access and 30-day refresh tokens in URL query parameters.
- **Exploit / Failure Scenario:**
  1. **Login CSRF / Session Fixation:** An attacker sends a victim a link `https://<pwa-origin>/?token=<attacker_jwt>&refresh=<attacker_refresh>&id=<attacker_id>&email=<attacker_email>`. `AuthScreen.tsx` silently logs the victim into the attacker's account; subsequent appointments, symptoms, vitals, and Aadhaar/contact details entered by the victim are written into the attacker's account.
  2. **Mobile Scheme Hijacking:** A malicious app on the victim's Android device registers `patient-mobile://` and intercepts the OAuth callback intent containing the victim's raw `token` and `refresh`.
- **Remediation:** Bind OAuth completion to a short-lived client-generated `client_nonce` persisted in `sessionStorage` on Web (so it survives the full-page `window.location.assign` redirect) and in a React ref (`pendingOAuthNonceRef`) / `SecureStore` on native, require the exact `auth` route (handling both `parsed.path` on Web/Expo Go and `parsed.hostname` on native `patient-mobile://auth?...` deep links) and auth params **before** checking `client_nonce`, coordinate with `backend/auth/authController.js` to store `client_nonce` in the signed OAuth `state` and echo it back on `/auth/google/callback` (ideally exchanging a one-time authorization code via `POST /auth/google/exchange` instead of placing `token`/`refresh` in redirect URLs), and configure verified Android App Links (`https://` with `android:autoVerify="true"`):
```ts
// frontend/patient-mobile/src/screens/AuthScreen.tsx
// Import useRef from 'react':
// import { useEffect, useMemo, useRef, useState } from 'react';
const OAUTH_NONCE_KEY = 'hepziba.oauth.nonce';

function generateClientNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    // Native fallback if globalThis.crypto.getRandomValues is unavailable (install expo-crypto)
    const { getRandomBytes } = require('expo-crypto') as typeof import('expo-crypto');
    bytes.set(getRandomBytes(16));
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Inside AuthScreen component:
const pendingOAuthNonceRef = useRef<string | null>(null);

// In signInWithGoogle():
const clientNonce = generateClientNonce();
if (Platform.OS === 'web' && typeof sessionStorage !== 'undefined') {
  sessionStorage.setItem(OAUTH_NONCE_KEY, clientNonce);
} else {
  pendingOAuthNonceRef.current = clientNonce;
}
const startUrl =
  `${API_BASE_URL}/auth/google/start?redirect=${encodeURIComponent(returnUrl)}&client_nonce=${encodeURIComponent(clientNonce)}`;

// In handleDeepLink(url): validate route & auth params BEFORE checking client_nonce.
// Note: expo-linking parses `patient-mobile://auth?...` with hostname='auth' and path=null.
const cleanPath = path.replace(/^\/+/, '');
const isAuthRoute = cleanPath === 'auth' || String(parsed?.hostname ?? '') === 'auth';
if (!isAuthRoute || (!qp.token && !qp.error)) return false;

const expectedNonce =
  Platform.OS === 'web' && typeof sessionStorage !== 'undefined'
    ? sessionStorage.getItem(OAUTH_NONCE_KEY)
    : pendingOAuthNonceRef.current;
if (Platform.OS === 'web' && typeof sessionStorage !== 'undefined') {
  sessionStorage.removeItem(OAUTH_NONCE_KEY);
} else {
  pendingOAuthNonceRef.current = null;
}

if (!expectedNonce || qp.client_nonce !== expectedNonce) {
  setIsGoogleLoading(false);
  setGoogleError('OAuth session mismatch. Please try signing in again.');
  return true;
}
```

---

## High

### `[High] [Application Security & Trust Boundaries] Backend: Unverified Password Signup Plus Google OAuth Auto-Verification Enables Account Pre-Hijacking`
- **Location:** `backend/auth/authController.js:90-115,347-368,475-545`
- **Root Cause:** `registerPatient` (`POST /auth/register/patient`, lines `106-112`) inserts a new `users` row with `email_verified = FALSE` and the registrant's `password` hash, while `login` (`lines 358-360`) blocks unverified accounts with `403 EMAIL_NOT_VERIFIED`. However, when an existing patient later signs in with Google, `findOrCreatePatientFromGooglePayload` (`lines 497-504`) runs `UPDATE users SET email_verified=TRUE, verification_code=NULL, verification_code_expires_at=NULL WHERE id=$1` without rotating/invalidating the pre-existing unverified `password`, without updating `password_changed_at`, without clearing `reset_code` / attempt counters, and without revoking existing refresh tokens.
- **Exploit / Failure Scenario:** An attacker pre-registers a victim's email address via `POST /auth/register/patient` using an attacker-chosen password (and leaves it unverified). When the victim later signs into Hepziba via Google OAuth, `findOrCreatePatientFromGooglePayload` marks the account `email_verified = TRUE` while keeping the attacker's password hash intact. The attacker can now log into the victim's patient account at any time via `POST /auth/login` using their pre-set password and access all appointments, prescriptions, invoices, and Aadhaar/contact PHI.
- **Remediation:**
```js
// backend/auth/authController.js (inside findOrCreatePatientFromGooglePayload)
if (!user.email_verified) {
  const rotatedSecret = generateSecureToken(24);
  const rotatedHash = await hashPassword(rotatedSecret);
  const googleName = String(googlePayload.name || googlePayload.given_name || '').trim();
  await pool.query(
    `UPDATE users
        SET email_verified = TRUE,
            password = $1,
            password_changed_at = NOW(),
            name = COALESCE(NULLIF($2, ''), name),
            verification_code = NULL,
            verification_code_expires_at = NULL,
            reset_code = NULL,
            reset_code_expires_at = NULL,
            -- If Migration 012 (High #4) is applied, also reset verification_attempts = 0, reset_attempts = 0
            updated_at = NOW()
      WHERE id = $3`,
    [rotatedHash, googleName, user.id]
  );
  await revokeAllUserRefreshTokens(user.id);
}
```

### `[High] [Application Security & Trust Boundaries] Backend: OAuth Callback Fails Open on Missing, Expired, or Forged state Parameter`
- **Location:** `backend/auth/authController.js:635-662,728-764`
- **Root Cause:** In `googleOAuthCallback`, `consumeOAuthState(state)` returns `null` when `state` is missing, malformed, expired (>10 minutes), or fails HMAC verification, yet line 732 executes `const returnTo = (typeof state === 'string' && consumeOAuthState(state)) || defaultReturnTo;` and proceeds unconditionally to `exchangeCodeForTokens`, `verifyGoogleIdToken`, `findOrCreatePatientFromGooglePayload`, and `issueSession`. Additionally, `state` is not bound to the initiating user agent via an `HttpOnly` cookie or PKCE `code_verifier`.
- **Exploit / Failure Scenario:** An attacker starts an OAuth login with their own Google account, captures the Google authorization `code` before `/auth/google/callback` consumes it, and tricks a victim into opening `GET /auth/google/callback?code=<attacker_code>` (omitting `state` or supplying an invalid `state`). Because the callback falls back to `defaultReturnTo` instead of aborting, it exchanges the attacker's `code`, mints a session for the attacker's patient account, and redirects the victim's app/PWA to sign them into the attacker's session (Login CSRF / account fixation).
- **Remediation:**
```js
// backend/auth/authController.js
const crypto = require('crypto');

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const key = part.slice(0, idx).trim();
      const rawVal = part.slice(idx + 1).trim();
      out[key] = (() => {
        try {
          return decodeURIComponent(rawVal);
        } catch {
          return '';
        }
      })();
    }
  }
  return out;
}

function createOAuthState(returnTo, bindNonce, clientNonce = '') {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not configured');
  const bindHash = crypto.createHash('sha256').update(String(bindNonce || '')).digest('hex');
  const payload = b64urlEncode({
    r: returnTo,
    b: bindHash,
    ...(clientNonce ? { cn: clientNonce } : {}),
    n: crypto.randomBytes(16).toString('hex'),
    iat: Date.now(),
  });
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function consumeOAuthState(state, bindNonce) {
  try {
    if (!state || typeof state !== 'string' || !bindNonce || !process.env.JWT_SECRET) return null;
    const [payload, sig] = state.split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', process.env.JWT_SECRET).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const data = b64urlDecode(payload);
    if (!data || typeof data.r !== 'string' || typeof data.b !== 'string') return null;
    const expectedBind = crypto.createHash('sha256').update(String(bindNonce)).digest('hex');
    const ba = Buffer.from(data.b, 'hex');
    const bb = Buffer.from(expectedBind, 'hex');
    if (ba.length !== bb.length || !crypto.timingSafeEqual(ba, bb)) return null;
    if (Date.now() - Number(data.iat || 0) > 10 * 60 * 1000) return null;
    if (!isAllowedMobileRedirect(data.r)) return null;
    return {
      returnTo: data.r,
      clientNonce: typeof data.cn === 'string' ? data.cn : '',
    };
  } catch {
    return null;
  }
}

function redirectWithError(res, returnTo, message, clientNonce = '') {
  const sep = oauthReturnSeparator(returnTo);
  const params = new URLSearchParams({ error: message });
  if (clientNonce) params.set('client_nonce', clientNonce);
  return res.redirect(`${returnTo}${sep}${params.toString()}`);
}

exports.startGoogleOAuth = async (req, res) => {
  const { clientId, clientSecret, redirectUri, defaultReturnTo } = getGoogleOAuthConfig();
  const requested = typeof req.query.redirect === 'string' ? req.query.redirect : '';
  const returnTo = isAllowedMobileRedirect(requested) ? requested : defaultReturnTo;
  const clientNonce =
    typeof req.query.client_nonce === 'string' ? req.query.client_nonce.trim().slice(0, 128) : '';

  if (!clientId || !clientSecret || !redirectUri) {
    return res.status(500).json({ error: 'Google OAuth is not configured.' });
  }

  const bindNonce = crypto.randomBytes(16).toString('hex');
  let state;
  try {
    state = createOAuthState(returnTo, bindNonce, clientNonce);
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : 'OAuth state failed.' });
  }

  res.cookie('oauth_state_bind', bindNonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000,
    path: '/auth/google',
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    prompt: 'select_account',
    access_type: 'online',
    state,
  });
  return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
};

exports.googleOAuthCallback = async (req, res) => {
  const { clientId, clientSecret, redirectUri } = getGoogleOAuthConfig();
  const { code, state, error } = req.query;
  const bindNonce = parseCookies(req).oauth_state_bind || '';
  res.clearCookie('oauth_state_bind', { path: '/auth/google' });

  const stateData = typeof state === 'string' ? consumeOAuthState(state, bindNonce) : null;
  if (!stateData) {
    return res.status(400).json({ error: 'Invalid or expired OAuth state.' });
  }
  const { returnTo, clientNonce } = stateData;

  if (error) return redirectWithError(res, returnTo, String(error), clientNonce);
  if (!code || typeof code !== 'string') {
    return redirectWithError(res, returnTo, 'Google login was cancelled.', clientNonce);
  }
  if (!clientId || !clientSecret || !redirectUri) {
    return res.status(500).json({ error: 'Google OAuth is not configured on the backend.' });
  }
  // ...proceed with exchangeCodeForTokens and include `...(clientNonce ? { client_nonce: clientNonce } : {})`
  // in the callback URLSearchParams alongside token/id/name/email/role/refresh.
};
```

### `[High] [Application Security & Trust Boundaries] Backend: Google idToken Verification Fails Open When Audience Env Vars Are Unset`
- **Location:** `backend/auth/authController.js:55-76`
- **Root Cause:** `verifyGoogleIdToken(idToken)` checks `if (googleAudiences.length && !googleAudiences.includes(payload.aud))`. When `GOOGLE_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID`, and `GOOGLE_EXPO_CLIENT_ID` are all unset or empty, `googleAudiences.length` is `0` and audience validation is silently bypassed. It also omits explicit `payload.iss` verification.
- **Exploit / Failure Scenario:** In any deployment where the Google audience environment variables are omitted, an attacker can take a Google `id_token` issued for any unrelated third-party Google OAuth application where a victim signed in and submit it to `POST /auth/google` to obtain a valid Hepziba patient session for the victim's email.
- **Remediation:**
```js
// backend/auth/authController.js
const VALID_GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

async function verifyGoogleIdToken(idToken) {
  const googleAudiences = [
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_ANDROID_CLIENT_ID,
    process.env.GOOGLE_IOS_CLIENT_ID,
    process.env.GOOGLE_EXPO_CLIENT_ID,
  ]
    .map((s) => (s || '').trim())
    .filter(Boolean);

  if (googleAudiences.length === 0) {
    const err = new Error('Google OAuth audience is not configured.');
    err.status = 500;
    throw err;
  }

  const payload = await fetchJson(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
  );

  if (!payload || payload.error) {
    throw new Error(payload?.error_description || 'Invalid Google token');
  }
  if (!VALID_GOOGLE_ISSUERS.has(payload.iss)) {
    throw new Error('Google token issuer mismatch');
  }
  if (!googleAudiences.includes(payload.aud)) {
    throw new Error('Google token audience mismatch');
  }
  if (payload.email_verified !== 'true' && payload.email_verified !== true) {
    throw new Error('Google email not verified');
  }
  return payload;
}
```

### `[High] [Application Security & Trust Boundaries] Backend: 6-Digit OTP Codes Vulnerable to Brute-Force via Serverless In-Memory Rate Limiter and Missing Attempt Limits`
- **Location:** `backend/middleware/rateLimit.js:13-50`, `backend/auth/authController.js:108-115,278-346,376-478`
- **Root Cause:** `express-rate-limit` uses its default in-memory `MemoryStore`, which is not shared across Vercel serverless invocations (`backend/api/index.js`, `backend/vercel.json`) and resets on every cold start. Meanwhile, `registerPatient`, `resendVerification`, `verifyEmail`, `forgotPassword`, and `resetPassword` store and compare plaintext 6-digit (`10^6`) codes in `users.verification_code` / `users.reset_code` with no per-account failed-attempt counter or invalidation after repeated failures.
- **Exploit / Failure Scenario:** An attacker calls `POST /auth/forgot-password` for a target user and distributes `POST /auth/reset-password` guesses across concurrent Vercel lambda instances and/or rotating IP addresses within the 15-minute expiry window. Without a shared rate-limit store or DB-backed per-account failure cap, the 6-digit reset code can be brute-forced to take over the account.
- **Remediation:**
```sql
-- Migration 012: store hashed OTPs and enforce per-account attempt counters
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reset_attempts INTEGER NOT NULL DEFAULT 0;
```
```js
// backend/auth/authController.js — hash OTPs on write AND verify with constant-time compare + 5-attempt cap
const MAX_OTP_ATTEMPTS = 5;

function hashOtp(email, purpose, code) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not configured');
  return crypto.createHmac('sha256', secret).update(`${purpose}:${email}:${code}`).digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== 32 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Write side (registerPatient, resendVerification, forgotPassword):
// - registerPatient / resendVerification: store hashOtp(normalizedEmail, 'verify', code) and verification_attempts = 0
// - forgotPassword: store hashOtp(normalizedEmail, 'reset', code) and reset_attempts = 0
await client.query(
  `INSERT INTO users (name, email, password, role, email_verified, verification_code, verification_code_expires_at, verification_attempts)
   VALUES ($1,$2,$3,'patient',FALSE,$4,NOW() + INTERVAL '15 minutes',0) RETURNING id`,
  [name, normalizedEmail, hash, hashOtp(normalizedEmail, 'verify', code)]
);

// Verify side (resetPassword; apply identical atomic increment to verifyEmail using
// verification_attempts / verification_code / verification_code_expires_at):
const q = await pool.query(
  `UPDATE users
      SET reset_attempts = COALESCE(reset_attempts, 0) + 1
    WHERE email = $1
    RETURNING id, reset_code, reset_code_expires_at, reset_attempts,
              (reset_code_expires_at IS NOT NULL AND reset_code_expires_at > NOW()) AS code_valid`,
  [normalizedEmail]
);
if (!q.rows.length) return res.status(400).json({ error: 'Invalid or expired code.' });
const user = q.rows[0];
const expectedHash = hashOtp(normalizedEmail, 'reset', String(code).trim());
if (
  Number(user.reset_attempts || 0) > MAX_OTP_ATTEMPTS ||
  !user.reset_code ||
  !user.code_valid ||
  !timingSafeHexEqual(user.reset_code, expectedHash)
) {
  if (Number(user.reset_attempts || 0) >= MAX_OTP_ATTEMPTS) {
    await pool.query(
      `UPDATE users SET reset_code=NULL, reset_code_expires_at=NULL, reset_attempts=0 WHERE id=$1`,
      [user.id]
    );
  }
  return res.status(400).json({ error: 'Invalid or expired code.' });
}
```
Additionally, configure `express-rate-limit` in `backend/middleware/rateLimit.js` with a shared Redis or PostgreSQL `store` so limits persist across Vercel serverless instances. Note: switching OTP storage to HMAC-SHA256 hashes requires updating `backend/test/authCodeExpiry.test.js` (which currently mocks plaintext `'123456'` / `'654321'` and omits `JWT_SECRET`).

### `[High] [Application Security & Trust Boundaries] Backend: Login Email Change Without Password Confirmation or Re-Verification`
- **Location:** `backend/patients/patientController.js:198-256`, `backend/doctors/doctorController.js:33-58`
- **Root Cause:** Both `PUT /patients/me` and `PUT /doctors/me` allow authenticated users to overwrite `users.email` directly without verifying their current password, without setting `email_verified = FALSE` and confirming ownership of the new address via OTP, and without revoking existing sessions.
- **Exploit / Failure Scenario:** An attacker with brief access to an unlocked client or a stolen 15-minute access token updates `email` to an attacker-controlled address (which stays `email_verified = TRUE`) and immediately takes over the account permanently via Google OAuth or `POST /auth/forgot-password`. Conversely, if a patient sets their email to another person's Google email, that third party's Google OAuth login (`findOrCreatePatientFromGooglePayload`) will sign them into the patient's medical profile.
- **Remediation:**
```js
// backend/patients/patientController.js & backend/doctors/doctorController.js
// Reject non-empty email mutations on profile endpoints (ignore undefined, null, or ""):
if (
  email !== undefined &&
  email !== null &&
  String(email).trim() !== '' &&
  String(email).trim().toLowerCase() !== req.user.email
) {
  return res.status(400).json({
    error: 'Email changes require password confirmation and verification via /auth/request-email-change.',
  });
}

// Implement a two-step email change flow in backend/auth/authController.js:
// 1. POST /auth/request-email-change (roleAuth all): verify currentPassword with checkPassword(),
//    store pending_email + hashed 6-digit OTP (15m expiry), send OTP to newEmail.
// 2. POST /auth/confirm-email-change (roleAuth all): verify OTP, update users.email,
//    set password_changed_at = NOW(), and call revokeAllUserRefreshTokens(req.user.id).
```

### `[High] [Data Integrity, Migrations & Schema Safety] Backend: Admin Patient Update Coerces null to "null" / 0 and Crashes on Malformed Clinical Vitals`
- **Location:** `backend/patients/patientController.js:670-784,532-555,200-285`
- **Root Cause:** In `updatePatientById` (`PUT /patients/:id`, lines `670-784`), validation guards skip `null` values (`if (spo2 !== undefined && spo2 !== null && spo2 !== '' ...)`), yet the SQL parameter array at lines `760-772` converts `null` using `String(null).trim()` (producing the literal string `"null"` for `address`, `sex`, `mobile`, `aadhar_number`, `bp`) and `Number(null)` (producing `0` for `age`, `height_cm`, `weight_kg`, `spo2`). Additionally, `(Number(spo2) < 0 || Number(spo2) > 100)` in `registerWalkin` and `updatePatientById` fails to reject `NaN` (`"abc"`) and non-integers (`98.5`), and neither `updateMe`, `registerWalkin`, nor `updatePatientById` validates `dob` calendar validity or `NUMERIC(5,2)` upper bounds (`< 1000` for `height_cm`/`weight_kg`).
- **Exploit / Failure Scenario:** Sending `{ "age": null, "spo2": null, "mobile": null, "aadhar_number": null }` in a partial patient update silently overwrites valid patient vitals with `0` and `"null"`, corrupting medical/EHR records (`COALESCE` never triggers because the values are non-null). Sending `spo2: "abc"`, `dob: "invalid"`, or `height_cm: 1500` causes unhandled PostgreSQL `22P02`/`22007`/`22003` exceptions (HTTP 500).
- **Remediation:**
```js
// backend/patients/patientController.js — shared strict validator/normalizer
function parseOptionalText(raw) {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  return trimmed === '' ? null : trimmed;
}

function parseOptionalIntRange(raw, field, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    return { ok: false, error: `${field} must be a whole number between ${min} and ${max}.` };
  }
  return { ok: true, value: n };
}

function parseOptionalDecimalRange(raw, field, minExclusive, maxInclusive) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= minExclusive || n > maxInclusive) {
    return { ok: false, error: `${field} must be between ${minExclusive} and ${maxInclusive}.` };
  }
  return { ok: true, value: n };
}

function parseOptionalDateOnly(raw, field = 'dob') {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { ok: true, value: null };
  const s = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { ok: false, error: `${field} must be YYYY-MM-DD.` };
  const d = new Date(`${s}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    return { ok: false, error: `${field} is not a valid calendar date.` };
  }
  return { ok: true, value: s };
}
// Use these helpers identically in updateMe, registerWalkin, and updatePatientById.
```

### `[High] [Resilience, Reliability & Fault Tolerance] Backend: Permanent 503 Outage on Transient Startup DB Error and Unhandled Pool Error Crash`
- **Location:** `backend/db.js:32-39,199-239`, `backend/app.js:44-55,75-86`
- **Root Cause:** `db.js` runs `const ready = (async () => { ... })()` once at module load and exposes `pool.ready = ready` (setting `process.exitCode = 1` in `.catch`). If a transient network or pooler timeout occurs during a Vercel serverless cold start, `pool.ready` stays a permanently rejected Promise for the lifetime of that warm container, causing `app.js:50` and `/health/db` (`app.js:78`) to return `503` on all future requests. Furthermore, `pool` registers no `pool.on('error', ...)` listener; idle backend connection drops emit an unhandled `'error'` event on `pg.Pool`, crashing the Node process.
- **Exploit / Failure Scenario:** A brief Supabase pooler hiccup during cold start wedges a warm Vercel lambda into permanent 503 responses, or an idle TCP disconnect from Postgres crashes the long-running `backend/index.js` process, dropping active API traffic and the reminder worker.
- **Remediation:**
```js
// backend/db.js
pool.on('error', (err) => {
  console.error('[db] Unexpected idle client error:', err.message);
});

let readyPromise = null;
let readyResult = null;

async function runStartupValidation() {
  let utcZone = null;
  try {
    utcZone = await verifyUtcSession();
  } catch (err) {
    if (process.env.DB_REQUIRE_UTC !== '0') throw err;
    console.error(`[db] WARNING: UTC session check failed (DB_REQUIRE_UTC=0): ${err.message}`);
  }
  // ... optional schema ensure + checkRequiredSchema ...
  return { utcZone, ensureFailures, schema };
}

function ensureReady() {
  if (readyResult) return Promise.resolve(readyResult);
  if (!readyPromise) {
    readyPromise = runStartupValidation()
      .then((res) => { readyResult = res; return res; })
      .catch((err) => { readyPromise = null; throw err; });
  }
  return readyPromise;
}

pool.ensureReady = ensureReady;
// Preserve backward-compatible dynamic `pool.ready` getter for callers/tests:
Object.defineProperty(pool, 'ready', {
  enumerable: true,
  get: () => ensureReady(),
});
// Update both app.js:50 (readiness middleware) and app.js:78 (/health/db) and index.js to await db.ensureReady().
```

### `[High] [Dependency, Supply Chain & License Risk] Backend: Vulnerable nodemailer Version (8.0.11) with High-Severity Advisories`
- **Location:** `backend/package.json:26`, `backend/package-lock.json` (`node_modules/nodemailer`), `backend/mailer/mailer.js:1`
- **Root Cause:** `backend/package.json` pins `"nodemailer": "^8.0.7"` (installed `8.0.11` in `package-lock.json`). `npm audit --json` reports 15 advisories against `nodemailer <=10.1.3` (overall severity **High**), including `GHSA-p6gq-j5cr-w38f` (CVSS 7.1 High: message-level `raw` bypasses file/URL restrictions enabling arbitrary file read/SSRF), `GHSA-2x7j-588g-ccc2` and `GHSA-v53p-9fqp-m79j` (CVSS 7.5 High: quadratic ReDoS/DoS in `addressparser`), `GHSA-6vj9-mwq6-2f5v` (CVSS 5.9 Moderate: cross-transport TLS `servername` DNS cache reuse), and `GHSA-wmmp-3585-3rmp` / `GHSA-cc9r-2j5m-2m83` (recipient domain validation bypasses).
- **Exploit / Failure Scenario:** On deployments falling back to SMTP (`SMTP_USER`/`SMTP_PASS`), crafted email addresses or recipient syntax can trigger quadratic CPU exhaustion DoS on the Node event loop or SMTP recipient mis-parsing.
- **Remediation:** Upgrade `nodemailer` to the fixed semver-major release and harden transport options in `backend/mailer/mailer.js`:
```bash
cd backend && npm install nodemailer@^11.4.1
```
```js
// backend/mailer/mailer.js
const transport = nodemailer.createTransport({
  ...smtpConfig,
  disableFileAccess: true,
  disableUrlAccess: true,
});
```

### `[High] [Application Security & Trust Boundaries] Doctor-Admin Web: Long-Lived Staff Tokens Stored in localStorage Without CSP or Security Headers`
- **Location:** `frontend/doctor-admin-web/src/utils/apiClient.ts:6-39`, `frontend/doctor-admin-web/src/utils/authStorage.ts:4-34`, `frontend/doctor-admin-web/vercel.json:1-9`, `frontend/doctor-admin-web/index.html:1-19`
- **Root Cause:** `apiClient.ts` and `authStorage.ts` persist both the access JWT (duplicated under `hepziba.token` and legacy `token`) and the 30-day rotating `refreshToken` (`hepziba.refresh`), along with `hepziba.user`, in `localStorage`. Meanwhile, `vercel.json` defines only an SPA rewrite with zero HTTP security headers (`Content-Security-Policy`, `X-Frame-Options` / `frame-ancestors`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`), and `index.html` defines no CSP. Additionally, `saveSession` (`authStorage.ts:20-26`) does not remove a stale `hepziba.refresh` key when `session.refreshToken` is absent.
- **Exploit / Failure Scenario:** Because `doctor-admin-web` grants access to all patient EHRs, unmasked Aadhaar and mobile numbers (`?reveal=contact`), billing, inventory, and staff creation (`POST /auth/register/admin|doctor`), any XSS payload, compromised browser extension, or framed UI-redressing (clickjacking) attack can read `localStorage.getItem('hepziba.refresh')` and exfiltrate a 30-day persistent staff session or trigger privileged admin mutations without CSP/frame protections.
- **Remediation:** Add strict security headers in `frontend/doctor-admin-web/vercel.json`, stop duplicating legacy `token` writes in `localStorage` (and migrate `refreshToken` to an `HttpOnly; Secure; SameSite=Lax` cookie long-term), and remove stale `REFRESH_KEY` in `saveSession`:
```json
// frontend/doctor-admin-web/vercel.json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        {
          "key": "Content-Security-Policy",
          "value": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://hepziba-backend.vercel.app; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        },
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" },
        { "key": "Permissions-Policy", "value": "camera=(), microphone=(), geolocation=()" }
      ]
    }
  ],
  "rewrites": [
    {
      "source": "/((?!assets/|.*\\..*).*)",
      "destination": "/index.html"
    }
  ]
}
```
```ts
// frontend/doctor-admin-web/src/utils/authStorage.ts
export function saveSession(session: Session): void {
  localStorage.setItem(TOKEN_KEY, session.token);
  localStorage.setItem(USER_KEY, JSON.stringify(session.user));
  if (session.refreshToken) {
    localStorage.setItem(REFRESH_KEY, session.refreshToken);
  } else {
    localStorage.removeItem(REFRESH_KEY);
  }
  localStorage.removeItem('token');
  localStorage.removeItem('user');
}
```

### `[High] [Business Logic & State Integrity] Doctor-Admin Web: Infinite Redirect Loop in RequireRole and Patient Session Persistence on Staff Login`
- **Location:** `frontend/doctor-admin-web/src/components/RequireAuth.tsx:20-45`, `frontend/doctor-admin-web/src/components/AuthPanel.tsx:27-38`, `frontend/doctor-admin-web/src/App.tsx:144-153`
- **Root Cause:** `AuthPanel.tsx:27-36` posts to `/auth/login` (which accepts `patient`, `doctor`, and `admin` roles on the backend) and unconditionally calls `onSuccess(res.data)` at `AuthPanel.tsx:33` before checking `res.data.user.role`, persisting a patient's JWT and refresh token into `localStorage`, then navigates to `'/'` (`AuthPanel.tsx:35`), where `App.tsx:144-153` renders a non-looping error card with `Back to Login`. However, `RequireRole` (`RequireAuth.tsx:30-37`) checks `if (session.user.role !== role)` and renders `<Navigate to={session.user.role === 'admin' ? '/admin' : '/doctor'} replace />`, assuming every non-`admin` user is a `doctor`.
- **Exploit / Failure Scenario:** When a patient navigates to `/doctor` or `/admin` (directly, via bookmark, or after signing in on the staff origin where `AuthPanel.tsx:33` already persisted live patient tokens into `localStorage`), `RequireRole` on `/admin` redirects `'patient'` to `/doctor`; on `/doctor`, `RequireRole` sees `'patient' !== 'doctor'` and renders `<Navigate to="/doctor" replace />`, triggering an infinite client-side redirect loop and React maximum-update-depth crash while leaving live patient tokens stored in the staff origin.
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/AuthPanel.tsx
const res = await apiClient.post<Session>('/auth/login', {
  email: email.trim().toLowerCase(),
  password,
});
const nextRole = res.data.user.role;
if (nextRole !== 'admin' && nextRole !== 'doctor') {
  void apiClient
    .post(
      '/auth/logout',
      res.data.refreshToken ? { refreshToken: res.data.refreshToken } : {},
      res.data.token ? { headers: { Authorization: `Bearer ${res.data.token}` } } : undefined,
    )
    .catch(() => {});
  onError('Only doctor and admin accounts can sign in here. Patients should use the mobile app.');
  return;
}
onSuccess(res.data);
navigate(nextRole === 'admin' ? '/admin' : '/doctor', { replace: true });
```
```tsx
// frontend/doctor-admin-web/src/components/RequireAuth.tsx
export function RequireRole({
  session,
  restored,
  role,
  children,
}: {
  session: Session | null;
  restored: boolean;
  role: 'doctor' | 'admin';
  children: ReactNode;
}) {
  const location = useLocation();
  if (!restored) return <p className="muted shell">Restoring session…</p>;
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (session.user.role !== role) {
    const target =
      session.user.role === 'admin'
        ? '/admin'
        : session.user.role === 'doctor'
          ? '/doctor'
          : '/login';
    return <Navigate to={target} replace />;
  }
  return <>{children}</>;
}
```

### `[High] [Business Logic & State Integrity] Doctor-Admin Web: Declining a Pending Appointment Sends the Default Acceptance Message to the Patient`
- **Location:** `frontend/doctor-admin-web/src/components/AdminPanel.tsx:98-111,311-323`, `backend/admin/adminController.js:374-385`
- **Root Cause:** `messageFor(a)` (`AdminPanel.tsx:98-111`) prefills a `pending` appointment's message textarea with `ACCEPT_DEFAULT` (`'Your request is accepted. Please be at the clinic 10 minutes before your scheduled time.'`) whenever `appointment.notes` is empty (e.g., walk-in bookings), and otherwise prefills `appointment.notes` (e.g., mobile bookings that populate `notes` with patient symptoms). Both the `Accept` button (`line 312`) and the `Decline` button (`line 318`) read `messageFor(a)` and pass it as `notes` to `updateAppointment(a.id, { status: 'cancelled', notes: messageFor(a) || undefined })`. On the backend (`backend/admin/adminController.js:374-385`, line `378` for `cancelled`), `notifyAppointmentOwner` sends whatever non-empty `notes` was passed as the push notification body.
- **Exploit / Failure Scenario:** When clinic staff click **Decline** on a pending appointment without manually clearing the prefilled textarea, walk-in/empty-note bookings save `"Your request is accepted. Please be at the clinic 10 minutes before your scheduled time."` into `appointments.notes` and send a push notification titled `"Visit cancelled"` whose body tells the patient their visit was accepted—causing declined patients to travel to the clinic for a cancelled appointment; similarly, mobile bookings with `notes` send the patient's unedited symptom text back as the cancellation message.
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/AdminPanel.tsx
const ACCEPT_DEFAULT =
  'Your request is accepted. Please be at the clinic 10 minutes before your scheduled time.';
const DECLINE_DEFAULT =
  'Your visit request could not be accommodated at this time. Please contact the clinic for another slot.';

const messageFor = (appointment: Appointment) =>
  msgDrafts[appointment.id] ??
  (typeof appointment.notes === 'string' && appointment.notes ? appointment.notes : '');

// Inside queueActions:
<button
  className="acceptBtn"
  disabled={!!busy}
  onClick={() => {
    setNewIds((prev) => prev.filter((id) => id !== a.id));
    const note = messageFor(a).trim() || ACCEPT_DEFAULT;
    run(`accept-${a.id}`, () => updateAppointment(a.id, { status: 'confirmed', notes: note }));
  }}
>
  Accept
</button>
<button
  className="declineBtn"
  disabled={!!busy}
  onClick={() => {
    setNewIds((prev) => prev.filter((id) => id !== a.id));
    const note = messageFor(a).trim() || DECLINE_DEFAULT;
    run(`decline-${a.id}`, () => updateAppointment(a.id, { status: 'cancelled', notes: note }));
  }}
>
  Decline
</button>
```

### `[High] [Business Logic & State Integrity] Doctor-Admin Web: Billing Patient Picker and Direct "Bill" Action Fail Beyond the First 50 Patients`
- **Location:** `frontend/doctor-admin-web/src/components/AdminPanel.tsx:173-181,440-446,624-649,733-753`, `frontend/doctor-admin-web/src/hooks/useAdminData.ts:13`
- **Root Cause:** `useAdminData.ts:13` fetches only the latest 50 patients (`PATIENTS_BATCH = 50`, `offset=0`), and `AdminPanel.tsx` never calls `loadMore('patients')`. In Billing (`view === 'billing'`), `billMatches` filters only those 50 in-memory records (`AdminPanel.tsx:174-180`), and `billPatient` resolves via `patients.find((p) => p.patient_id === billPatientId) ?? null` (`line 173`). Meanwhile, `Accounts -> Patients` (`PatientManagement.tsx`) searches `/patients?q=...` across the entire database and passes the selected `Patient` to `onSelectPatientForBilling` (`AdminPanel.tsx:440-446`), which only stores `billPatientId`.
- **Exploit / Failure Scenario:** Once the clinic registers more than 50 patients, staff cannot find older patients in the Billing search box. Worse, if staff locate an older patient in `Accounts -> Patients` and click **Bill**, `billPatientId` is set to e.g. `12`, `billPatient` evaluates to `null` (not in the first 50 rows), the UI displays an empty `" · "` chip, and clicking **Create invoice** throws `'Pick a patient from the search list first.'`—completely blocking invoicing for older patients.
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/AdminPanel.tsx
const [selectedBillPatient, setSelectedBillPatient] = useState<{
  patient_id: number;
  name: string;
  patient_code?: string | null;
  mobile?: string | null;
} | null>(null);
const [billResults, setBillResults] = useState<Patient[]>([]);
const billSearchSeq = useRef(0);

useEffect(() => {
  const q = billQuery.trim();
  if (!q) {
    setBillResults([]);
    return;
  }
  const seq = ++billSearchSeq.current;
  const timer = setTimeout(async () => {
    try {
      const res = await apiClient.get<Patient[]>('/patients', {
        params: { q, limit: 10, reveal: 'contact' },
      });
      if (seq === billSearchSeq.current) {
        setBillResults(Array.isArray(res.data) ? res.data : []);
      }
    } catch {
      if (seq === billSearchSeq.current) setBillResults([]);
    }
  }, 250);
  return () => clearTimeout(timer);
}, [billQuery]);

// In PatientManagement callback:
onSelectPatientForBilling={(p) => {
  const pid = p.patient_id ?? p.id;
  setView('billing');
  setSelectedBillPatient(pid ? { patient_id: pid, name: p.name, patient_code: p.patient_code, mobile: p.mobile } : null);
  setBillQuery('');
  setBillApptId('');
  setNotice('');
}}
```

### `[High] [Concurrency, Distributed State & Thread Safety] Doctor-Admin Web: Session Resurrection Race Between In-Flight Token Refresh and Logout (Plus Redundant Multi-Tab Rotation)`
- **Location:** `frontend/doctor-admin-web/src/utils/apiClient.ts:55-123`, `frontend/doctor-admin-web/src/hooks/useSession.ts:34-49`
- **Root Cause:** `logout()` (`useSession.ts:34-49`) clears `localStorage` synchronously (`clearSession()`) and triggers `/auth/logout` asynchronously. If an API call triggered `performRefreshLocked()` (`apiClient.ts:58-105`) right before logout (either in the same tab or another tab), when `axios.post('/auth/refresh')` resolves, `performRefreshLocked` unconditionally writes the returned `token`, `refreshToken`, and `user` back into `localStorage` (`lines 81-86`) and dispatches `SESSION_UPDATED_EVENT`, without checking whether the session was cleared or rotated while in flight. Additionally, when multiple tabs enter `performRefreshLocked` serially via `navigator.locks`, Tab 2 fails to check whether Tab 1 already rotated `tokenBefore` and issues a redundant `/auth/refresh` rotation.
- **Exploit / Failure Scenario:** A doctor/admin clicks **Log out** while a background request (such as `AdminPanel`'s 10s queue poll) is awaiting `/auth/refresh`; milliseconds after navigating to `/login`, `SESSION_UPDATED_EVENT` fires, `useSession` reloads the newly persisted credentials from `localStorage`, and `App.tsx` silently logs the user back into `/admin` or `/doctor` on an unattended workstation.
- **Remediation:**
```ts
// frontend/doctor-admin-web/src/utils/apiClient.ts
async function performRefreshLocked(failedToken?: string): Promise<string | null> {
  const currentToken = getStoredToken();
  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) return null;

  // Another tab already rotated the access token while we waited for the lock.
  if (failedToken && currentToken && currentToken !== failedToken) {
    return currentToken;
  }

  try {
    const res = await axios.post(
      `${API_BASE_URL}/auth/refresh`,
      { refreshToken },
      { timeout: 15000 },
    );
    const data = res.data as { token?: string; refreshToken?: string; user?: unknown };
    if (!data?.token) {
      throw new RefreshTransientError('Invalid refresh response');
    }

    // Abort persistence if the user logged out (or another session replaced storage) while in flight.
    if (getStoredRefreshToken() !== refreshToken) {
      void axios
        .post(
          `${API_BASE_URL}/auth/logout`,
          data.refreshToken ? { refreshToken: data.refreshToken } : {},
          { headers: { Authorization: `Bearer ${data.token}` }, timeout: 5000 },
        )
        .catch(() => {});
      return null;
    }

    localStorage.setItem(TOKEN_KEY, data.token);
    if (data.refreshToken) localStorage.setItem(REFRESH_KEY, data.refreshToken);
    if (data.user) localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(SESSION_UPDATED_EVENT));
    }
    return data.token;
  } catch (err) {
    if (err instanceof RefreshTransientError) throw err;
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      if (status === 401 || status === 400) {
        const tokenAfter = getStoredToken();
        if (failedToken && tokenAfter && tokenAfter !== failedToken) return tokenAfter;
        return null;
      }
    }
    throw new RefreshTransientError('Could not refresh session right now');
  }
}
```

### `[High] [Dependency, Supply Chain & License Risk] Doctor-Admin Web: 16 Known Dependency Vulnerabilities Including Critical Vite Dev Server RCE and High Runtime CVEs`
- **Location:** `frontend/doctor-admin-web/package.json:14,17,30`, `frontend/doctor-admin-web/package-lock.json`
- **Root Cause:** Running `npm audit --json` against `frontend/doctor-admin-web` reports **16 vulnerabilities** (`2 critical`, `4 high`, `10 moderate`):
  - **`vite`** (direct devDep `^8.0.12`, locked `8.3.5`, vulnerable `8.3.0 - 8.3.6`): `GHSA-p4f5-76q4-ffq7` (**Critical** — network-exposed dev server permits RCE; fixed in `>=8.3.7`).
  - **`cross-spawn`** (transitive `7.0.0 - 7.1.0`): `GHSA-ghv9-86vm-4v8m` (**Critical**), `GHSA-m6qr-m48x-3xhh` (**High**), `GHSA-w3gc-668g-rf8f` (**High**, CVSS 8.1).
  - **`axios`** (direct prod `^1.19.0`, locked `1.20.0`, vulnerable `1.0.0 - 1.21.1`): `GHSA-6746-99mh-37fc` (**High**, prototype-polluted unsubscribe uncaught exception) and `GHSA-26pv-57r2-4g6r` (Moderate, CVSS 5.9, `allowAbsoluteUrls` bypass).
  - **`react-router-dom`** (direct prod `^7.18.2`, locked `7.18.4` via `react-router` `7.0.0 - 7.18.4`): `GHSA-2rq8-3rm6-2w8f` (**High**, CVSS 7.5, SSR DoS) and `GHSA-qhgm-jj2j-75wj` (**High**, CVSS 7.4, prototype pollution via vendored `turbo-stream`).
  - **`follow-redirects`** (transitive `1.16.0 - 1.16.1`): `GHSA-mrwp-f3q8-3g9p` (rated **High** by npm, CVSS 5.9, cross-realm `sensitiveHeaders` drop).
  - Plus **10 Moderate** advisories in dev/lint tooling (`eslint`, `typescript-eslint`, `@typescript-eslint/*`, `@eslint/config-array`, `minimatch`, `semver`).
- **Exploit / Failure Scenario:** Any developer running `npm run dev` on a shared clinic/office Wi-Fi or LAN with `vite --host` exposes the workstation to unauthenticated dev-server RCE (`GHSA-p4f5-76q4-ffq7`); production bundles ship vulnerable `axios@1.20.0` and `react-router-dom@7.18.4` releases.
- **Remediation:** Upgrade `vite`, `axios`, `react-router-dom`, and transitive tooling to patched versions and enforce `npm ci` against a committed lockfile:
```bash
cd frontend/doctor-admin-web
npm install vite@^8.3.7 axios@^1.22.0 react-router-dom@^7.18.5
npm audit fix
```

### `[High] [Concurrency, Distributed State & Thread Safety] Patient Mobile: Cross-Tab Refresh Token Race and Logout Session Resurrection Race in App.tsx`
- **Location:** `frontend/patient-mobile/App.tsx:163-271,362-393`, `frontend/patient-mobile/src/utils/apiClient.ts:116-127`, `frontend/patient-mobile/src/utils/tokenStore.ts:37-115`
- **Root Cause:** The backend `POST /auth/refresh` endpoint (`backend/auth/authController.js:780`) performs single-use refresh token rotation and revokes the entire token family if an already-rotated token is presented again. In `App.tsx:229-271`, `inflightRefreshRef` only serializes calls within a single JS runtime/tab, and line 232 reads `sessionRef.current ?? (await loadSession()...)`—preferring the stale in-memory `sessionRef.current` over persisted storage, with no cross-tab lock (`navigator.locks`) or `storage` event synchronization. In addition, `handleLogout()` (`App.tsx:165-218`) sets `loggingOutRef.current = true` and `sessionRef.current = null` synchronously before awaiting `fetch('/patients/push-token')` and `fetch('/auth/logout')`, whereas `refreshAccessToken()` (`App.tsx:229-271`) never checks `loggingOutRef.current` or verifies that persisted storage was not cleared while `fetch('/auth/refresh')` was in flight before writing `sessionRef.current = next`, `setSession(next)`, and `await saveSession(next)`.
- **Exploit / Failure Scenario:**
  1. **Cross-Tab Token Family Revocation:** A patient opens the PWA in two browser tabs (or reopens the app while a background tab wakes on `visibilitychange` at `App.tsx:383`) after the 15-minute access token expires. Tab A refreshes with `RT1`, rotating it to `RT2` in `localStorage`. Tab B still holds `RT1` in `sessionRef.current` (or starts concurrently before Tab A finishes) and sends `RT1` to `/auth/refresh`. The backend treats `RT1` as stolen-token reuse, revokes the entire token family, returns `401`, and Tab B executes `handleLogout()`, unexpectedly terminating the patient's session across all tabs.
  2. **Session Resurrection After Logout:** If a background 30s poll (`PatientHomeScreen.tsx:504-518`), `visibilitychange` (`App.tsx:383`), or in-flight `apiGet` triggers `refreshAccessToken()` immediately before the user taps **Log out**, `/auth/refresh` can resolve after `clearSession()` and write the newly rotated session back into `sessionRef.current`, React state, and `localStorage`/`SecureStore`—silently logging the patient back in.
- **Remediation:**
```ts
// frontend/patient-mobile/App.tsx
const executeRefresh = async (previousToken?: string): Promise<string | null> => {
  if (loggingOutRef.current) return null;
  const latest = await loadSession().catch(() => null);
  if (loggingOutRef.current || !latest?.refreshToken) return null;
  if (previousToken && latest.token !== previousToken && !isJwtExpiringSoon(latest.token)) {
    sessionRef.current = latest;
    setSession(latest);
    return latest.token;
  }

  // ...perform fetch('/auth/refresh', { refreshToken: latest.refreshToken }) -> payload...
  const afterFetch = await loadSession().catch(() => null);
  if (loggingOutRef.current || !afterFetch?.refreshToken || afterFetch.refreshToken !== latest.refreshToken) {
    // User logged out (or another session replaced storage) while /auth/refresh was in flight:
    // revoke the newly issued token server-side and abort persistence.
    if (payload?.token) {
      void fetch(`${API_BASE_URL}/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${payload.token}` },
        body: JSON.stringify(payload.refreshToken ? { refreshToken: payload.refreshToken } : {}),
      }).catch(() => {});
    }
    return null;
  }
  // Safe to persist `next` into sessionRef, setSession, and saveSession.
};

if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.locks) {
  const prev = sessionRef.current?.token;
  return navigator.locks.request('hepziba-patient-auth-refresh', () => executeRefresh(prev));
}
return executeRefresh(sessionRef.current?.token);
```

### `[High] [Application Security & Trust Boundaries] Patient Mobile: Missing Security Headers and CSP in Vercel Config Exposes Web PWA localStorage Tokens to XSS & Clickjacking`
- **Location:** `frontend/patient-mobile/vercel.json:11-25`, `frontend/patient-mobile/src/utils/tokenStore.ts:13-16,37-65`
- **Root Cause:** On Web/PWA, `tokenStore.ts` persists the access JWT (`hepziba.auth.token`) and 30-day refresh token (`hepziba.auth.refresh`) in `window.localStorage`, which is accessible to any script executing in the origin. `frontend/patient-mobile/vercel.json` only attaches headers to `/sw.js` and `/manifest.json`, leaving `index.html` and all app routes without `Content-Security-Policy`, `X-Frame-Options` (`frame-ancestors`), `X-Content-Type-Options`, `Referrer-Policy`, or `Strict-Transport-Security`.
- **Exploit / Failure Scenario:** Any XSS vector or injected third-party script can silently read `hepziba.auth.refresh` from `localStorage` and mint fresh patient sessions for 30 days, while missing `X-Frame-Options` / `frame-ancestors` allows UI redressing/clickjacking of appointment booking and profile actions.
- **Remediation:** Add defense-in-depth security headers for `/(.*)` in `frontend/patient-mobile/vercel.json` (and migrate Web/PWA refresh tokens to `HttpOnly; Secure; SameSite=Lax` cookies):
```json
    {
      "source": "/(.*)",
      "headers": [
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" },
        { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains; preload" },
        { "key": "Permissions-Policy", "value": "camera=(), microphone=(), geolocation=()" },
        {
          "key": "Content-Security-Policy",
          "value": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://res.cloudinary.com; connect-src 'self' https://hepziba-backend.vercel.app https://api.cloudinary.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self';"
        }
      ]
    }
```

### `[High] [Application Security & Trust Boundaries] Patient Mobile: Android Manifest Enables Backups, Declares Unused RECORD_AUDIO & SYSTEM_ALERT_WINDOW, and Ships Unminified Release Builds`
- **Location:** `frontend/patient-mobile/android/app/src/main/AndroidManifest.xml:4-9,17`, `frontend/patient-mobile/app.json:21-27`, `frontend/patient-mobile/android/app/build.gradle:69,120-126`, `frontend/patient-mobile/android/gradle.properties:56`, `frontend/patient-mobile/package.json:22`
- **Root Cause:** `AndroidManifest.xml:17` sets `android:allowBackup="true"`, permitting backup of non-SecureStore local app data via ADB/cloud backups on a medical application. Lines 4–5 (and `app.json:22`) request `android.permission.RECORD_AUDIO` (unused across all app code) and `android.permission.SYSTEM_ALERT_WINDOW` in the **main** manifest rather than `debug` only. Additionally, `android/app/build.gradle:69,121-124` defaults `enableMinifyInReleaseBuilds` and `enableShrinkResources` to `false`, `android/gradle.properties:56` sets `EX_DEV_CLIENT_NETWORK_INSPECTOR=true`, and `package.json:22` includes `expo-dev-client` in production `dependencies`.
- **Exploit / Failure Scenario:** Attackers with physical/ADB access can extract backed-up application state; release APKs ship unobfuscated Kotlin/Java classes with oversized binaries; and `RECORD_AUDIO`/`SYSTEM_ALERT_WINDOW` expose unnecessary attack surface and trigger Google Play policy rejection.
- **Remediation:** Set `android:allowBackup="false"`, strip `RECORD_AUDIO` and `SYSTEM_ALERT_WINDOW` from `main/AndroidManifest.xml` and `app.json`, enable R8 minification & resource shrinking in `android/gradle.properties`, and move `expo-dev-client` to `devDependencies`:
```xml
<!-- frontend/patient-mobile/android/app/src/main/AndroidManifest.xml -->
<application
  android:name=".MainApplication"
  android:allowBackup="false"
  ... >
```
```properties
# frontend/patient-mobile/android/gradle.properties
android.enableMinifyInReleaseBuilds=true
android.enableShrinkResourcesInReleaseBuilds=true
EX_DEV_CLIENT_NETWORK_INSPECTOR=false
```

### `[High] [Application Security & Trust Boundaries] Patient Mobile: Cleartext LAN HTTP Fallback (http://192.168.0.240:3000) and Missing EXPO_PUBLIC_API_URL in EAS preview/production Profiles`
- **Location:** `frontend/patient-mobile/src/config/api.ts:9-18`, `frontend/patient-mobile/eas.json:11-26`
- **Root Cause:** `src/config/api.ts:9-18` silently falls back to `DEV_FALLBACK_URL = 'http://192.168.0.240:3000'` whenever `EXPO_PUBLIC_API_URL` is empty. Meanwhile, `eas.json` only sets `EXPO_PUBLIC_API_URL` inside the `simulator` build profile (lines 14-18), omitting it from `preview` (lines 11-13) and `production` (lines 24-26).
- **Exploit / Failure Scenario:** Any EAS `preview` or `production` build (or web export) executed without a local `.env` or EAS dashboard secret silently compiles `http://192.168.0.240:3000` into the release bundle. On Android 9+ (where cleartext HTTP is disabled in release builds) the app completely fails to connect; on platforms/configurations permitting HTTP, patient credentials, refresh tokens, and medical records are sent unencrypted to an arbitrary LAN IP (`192.168.0.240`).
- **Remediation:**
```ts
// frontend/patient-mobile/src/config/api.ts
const DEV_FALLBACK_URL = 'http://192.168.0.240:3000';

function normalizeBaseUrl(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) return DEV_FALLBACK_URL;
    throw new Error('EXPO_PUBLIC_API_URL must be configured for production builds.');
  }
  if (typeof __DEV__ !== 'undefined' && !__DEV__ && !trimmed.startsWith('https://')) {
    throw new Error('EXPO_PUBLIC_API_URL must use https:// in production builds.');
  }
  return trimmed;
}
```
And configure `EXPO_PUBLIC_API_URL` in `frontend/patient-mobile/eas.json` for both `preview` and `production` profiles.

### `[High] [Dependency, Supply Chain & License Risk] Patient Mobile: 20 Known Dependency Vulnerabilities (1 Critical, 5 High) Including Deprecated react-native-vector-icons`
- **Location:** `frontend/patient-mobile/package.json:12-46`, `frontend/patient-mobile/package-lock.json`
- **Root Cause:** Running `npm audit --json` against `frontend/patient-mobile` reports **20 vulnerabilities** (`1 critical`, `5 high`, `14 moderate`) across 565 dependencies, including `cross-spawn` (`7.0.0 - 7.1.0`, **Critical** command injection `GHSA-ghv9-86vm-4v8m`), `node-forge` (`<=1.4.6`, **High** TLS/ASN.1/signature flaws), `ws` (`7.0.0 - 7.5.15 || 8.0.0 - 8.23.3`, **High** DoS), `zod` (`<4.6.6`, **High** `GHSA-mrhx-c7xc-m3w5`), `js-yaml` (`4.0.0 - 4.3.2`, **High** uncontrolled resource consumption), `@expo/cli` (**High**), plus 14 Moderate advisories (`expo`, `expo-splash-screen`, `@expo/config`, `glob`, `minimatch`, `semver`, `terser`, `ua-parser-js`). Additionally, `react-native-vector-icons@^10.3.0` (line 40) is marked **DEPRECATED** upstream.
- **Exploit / Failure Scenario:** Clean CI/EAS builds pull floating `^`/`~` transitive packages containing critical/high build-tooling CVEs (`cross-spawn` command injection on Windows build hosts, `node-forge`/`ws`/`zod`/`js-yaml` DoS/crypto risks) and rely on an unmaintained icon library.
- **Remediation:** Pin transitive security overrides in `frontend/patient-mobile/package.json`, upgrade `expo`/`@expo/cli` to resolve `zod <4.6.6` cleanly (avoiding a breaking v4 `zod` override or pinning below `4.6.6`), replace `react-native-vector-icons` with `@expo/vector-icons` (already installed at line 14), move `expo-dev-client` to `devDependencies`, and run `npm audit`:
```json
// frontend/patient-mobile/package.json
  "overrides": {
    "cross-spawn": ">=7.1.1",
    "js-yaml": ">=4.3.3",
    "node-forge": ">=1.5.0",
    "ws": ">=8.23.4"
  }
```
```bash
cd frontend/patient-mobile
npx expo install expo@latest
npm uninstall react-native-vector-icons && npm audit fix
```

---

## Medium

### `[Medium] [Application Security & Trust Boundaries] Backend: Redirect Allowlist Fails Open When NODE_ENV Is Unset/Staging and Has Path-Prefix Boundary Bug`
- **Location:** `backend/utils/redirects.js:21-43`
- **Root Cause:** `isAllowedMobileRedirect` disables `exp://`, `http://localhost`, and RFC1918 LAN redirects (`192.168.*`, `10.*`) only when `nodeEnv === 'production'`. If `NODE_ENV` is unset or set to `staging`/`preview`, arbitrary LAN/Expo redirects are permitted. Additionally, `target.pathname.startsWith(allowed.pathname)` lacks a path-segment boundary check.
- **Exploit / Failure Scenario:** On a staging/misconfigured host without `NODE_ENV=production`, an attacker sends a victim to `/auth/google/start?redirect=http://192.168.1.10:8081/steal` (or `exp://...`), exfiltrating the issued `token` and `refresh` parameters returned by `/auth/google/callback`.
- **Remediation:**
```js
// backend/utils/redirects.js
function pathStartsWithSegment(targetPath, allowedPath) {
  const base = allowedPath.endsWith('/') ? allowedPath.slice(0, -1) : allowedPath;
  if (!base) return true;
  return targetPath === base || targetPath.startsWith(`${base}/`);
}

function isAllowedMobileRedirect(url, options = {}) {
  if (!url || typeof url !== 'string') return false;
  const value = url.trim();
  if (!value) return false;

  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  // ... allowlist parsing using pathStartsWithSegment(target.pathname, allowed.pathname) ...
  if (value.startsWith('patient-mobile://')) return true;

  // Fail closed unless explicitly running in development or test.
  if (nodeEnv !== 'development' && nodeEnv !== 'test') return false;

  return (
    value.startsWith('exp://') ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(value) ||
    /^http:\/\/(192\.168\.|10\.)/.test(value)
  );
}
```

### `[Medium] [Application Security & Trust Boundaries] Backend: Web Push Token Not Canonicalized or Deactivated on Logout for Object/Uncanonicalized Payloads`
- **Location:** `backend/auth/authController.js:814-821`, `backend/patients/patientController.js:35-89`
- **Root Cause:** `savePushToken` normalizes Web Push subscriptions with `canonicalizePushToken(rawInput)` (`JSON.stringify({ endpoint, keys: { p256dh, auth } })`), whereas `POST /auth/logout` checks `typeof pushToken === 'string'` and compares `token = $2` against `pushToken.trim()`.
- **Exploit / Failure Scenario:** When a PWA client logs out on a shared browser and sends a Web Push subscription object (or uncanonicalized JSON string) in `pushToken`, `UPDATE patient_push_tokens` matches zero rows, leaving `is_active = TRUE` so subsequent clinic notifications for the logged-out user still deliver to that browser.
- **Remediation:**
```js
// backend/auth/authController.js (inside exports.logout)
const { canonicalizePushToken } = require('../utils/push');
const canonicalPush = pushToken ? canonicalizePushToken(pushToken) : '';
if (actorUserId && canonicalPush) {
  await pool.query(
    `UPDATE patient_push_tokens
        SET is_active = FALSE, updated_at = NOW()
      WHERE user_id = $1 AND token = $2 AND is_active IS TRUE`,
    [actorUserId, canonicalPush],
  ).catch((err) => {
    console.error('logout push token cleanup failed:', err.message);
  });
}
```

### `[Medium] [Business Logic & State Integrity] Backend: Admin User Update Allows Last-Admin Self-Demotion and Fails to Revoke Refresh Tokens on Deactivation/Role Change`
- **Location:** `backend/admin/adminController.js:97-174`
- **Root Cause:** `PUT /admin/users/:id` prevents an admin from deactivating themselves or the last active admin (`if (active === false)`), but does not enforce those same checks when `role` is changed from `'admin'` to `'doctor'` or `'patient'`. Additionally, neither `updateUser` nor `deleteUser` revokes active `refresh_tokens` on deactivation or role change.
- **Exploit / Failure Scenario:** The sole active admin changes their own role to `'patient'` or `'doctor'`, permanently locking all admin operations (including `/auth/register/admin`). Separately, a deactivated account that is later re-activated retains pre-deactivation refresh tokens in `refresh_tokens`.
- **Remediation:**
```js
// backend/admin/adminController.js (inside exports.updateUser transaction, before UPDATE)
const demotingAdmin = existing.role === 'admin' && Boolean(nextRole) && nextRole !== 'admin';
const deactivating = active === false;

if (deactivating || demotingAdmin) {
  if (userId === req.user.id) {
    await client.query('ROLLBACK');
    return res.status(400).json({ error: 'You cannot deactivate or demote your own admin account.' });
  }
  if (existing.role === 'admin') {
    const admins = await client.query(
      "SELECT COUNT(*)::int AS n FROM users WHERE role='admin' AND COALESCE(active, TRUE) = TRUE AND id<>$1",
      [userId]
    );
    if (admins.rows[0].n === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'At least one active admin is required.' });
    }
  }
}
// After UPDATE users ... inside the same transaction (and in deleteUser):
if (deactivating || (nextRole && nextRole !== existing.role)) {
  await client.query(
    `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW())
      WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId]
  );
}
```

### `[Medium] [Concurrency, Distributed State & Thread Safety] Backend: Multi-Item Invoice Stock Deduction Can Deadlock Under Concurrent Requests and Lacks Unique Inventory Name Guard`
- **Location:** `backend/billing/billingController.js:176-200`, `backend/sql/001_hospital_alignment.sql:100-108`
- **Root Cause:** `createInvoice` loops over `cleanItems` in request order and updates `inventory_items` one row at a time inside a transaction. Furthermore, `inventory_items` has no `UNIQUE (LOWER(btrim(name)))` constraint, so duplicate item names silently split stock while `ORDER BY id LIMIT 1` only reads/updates the first row.
- **Exploit / Failure Scenario:** Two concurrent invoices submitting `[Med A, Med B]` and `[Med B, Med A]` acquire row locks in opposite order, triggering PostgreSQL deadlock (`40P01`) and failing checkout with HTTP 500. Duplicate inventory names cause false `"Insufficient stock"` errors or un-decremented duplicate batches.
- **Remediation:**
```sql
-- Migration 012: enforce case-insensitive unique inventory item names (after deduping)
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_items_name_lower_unique
  ON inventory_items (LOWER(btrim(name)));
```
```js
// backend/billing/billingController.js — aggregate by medicine name & update in deterministic id order
const qtyByName = new Map();
for (const item of cleanItems) {
  const key = item.medicine_name.toLowerCase();
  qtyByName.set(key, { name: item.medicine_name, qty: (qtyByName.get(key)?.qty || 0) + item.quantity });
}
const invLookup = await client.query(
  `SELECT id, LOWER(name) AS key, name, stock
     FROM inventory_items
    WHERE LOWER(name) = ANY($1::text[])
    ORDER BY id ASC`,
  [Array.from(qtyByName.keys())]
);
const seenKeys = new Set();
for (const row of invLookup.rows) {
  if (seenKeys.has(row.key)) continue;
  seenKeys.add(row.key);
  const reqQty = qtyByName.get(row.key).qty;
  const dec = await client.query(
    `UPDATE inventory_items
        SET stock = stock - $1, updated_at = NOW()
      WHERE id = $2 AND stock >= $1
      RETURNING stock`,
    [reqQty, row.id]
  );
  if (!dec.rows.length) {
    await client.query('ROLLBACK');
    return res.status(400).json({
      error: `Insufficient stock for ${row.name} — have ${row.stock}, need ${reqQty}. Restock first.`,
    });
  }
}
```

### `[Medium] [Resilience, Reliability & Fault Tolerance] Backend: Vercel Serverless Deployment Never Runs Durable Appointment Reminders`
- **Location:** `backend/vercel.json:1-10`, `backend/api/index.js:1-5`, `backend/index.js:22-23`, `backend/utils/reminders.js:190-210`
- **Root Cause:** `startReminderWorker()` is started only in `backend/index.js`, whereas production is deployed via `backend/api/index.js` and `backend/vercel.json`, whose only configured cron is `/health/db` once daily (`0 6 * * *`). No HTTP cron route invokes `processDueReminders()`.
- **Exploit / Failure Scenario:** If an operator enables `APPOINTMENT_REMINDER_OFFSET_MINUTES` on Vercel, `createAppointment` persists rows in `appointment_reminders`, but no worker ever wakes up to deliver them.
- **Remediation:**
```js
// backend/app.js — authenticated internal cron tick for serverless deployments
const crypto = require('crypto');

app.post('/internal/reminders/tick', async (req, res) => {
  const expected = (process.env.CRON_SECRET || '').trim();
  const auth = req.headers.authorization || '';
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!expected || provided.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const { remindersEnabled, processDueReminders } = require('./utils/reminders');
  if (!remindersEnabled()) return res.json({ status: 'disabled', sent: 0, failed: 0 });
  const summary = await processDueReminders({ max: 100 });
  return res.json({ status: 'ok', ...summary });
});
```
Configure an external scheduler (passing `Authorization: Bearer $CRON_SECRET`) to call the tick endpoint every 1–5 minutes.

### `[Medium] [Application Security & Trust Boundaries] Backend: Remote PostgreSQL Connections Disable TLS Certificate Verification`
- **Location:** `backend/db.js:38`, `backend/scripts/createAdmin.js:8`, `backend/scripts/runMigrations.js:8`
- **Root Cause:** Non-local `pg.Pool` instances hardcode `ssl: { rejectUnauthorized: false }`, disabling certificate chain and hostname verification against remote Postgres servers.
- **Exploit / Failure Scenario:** An active MITM attacker between Vercel/Render and Supabase/Postgres can present an arbitrary certificate to intercept or modify queries containing PHI, Aadhaar numbers, password hashes, and refresh tokens.
- **Remediation:**
```js
// backend/db.js (and mirror in scripts/createAdmin.js, scripts/runMigrations.js)
const sslConfig = isLocalhost
  ? undefined
  : {
      rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== '0',
      ...(process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA.replace(/\\n/g, '\n') } : {}),
    };

const pool = new Pool({
  connectionString,
  max: process.env.DB_POOL_MAX ? Number(process.env.DB_POOL_MAX) : 1,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ...(utcOptionsDisabled ? {} : { options: '-c timezone=UTC' }),
  ...(sslConfig ? { ssl: sslConfig } : {}),
});
```

### `[Medium] [Data Integrity, Migrations & Schema Safety] Backend: Runtime Locking DDL on Every Serverless Cold Start and Incomplete runMigrations.js`
- **Location:** `backend/db.js:80-198,200-241`, `backend/scripts/runMigrations.js:26-100`
- **Root Cause:** `db.js` executes 25 `ensureStatements` (`24` DDL statements including `ALTER TABLE`, `CREATE INDEX` without `CONCURRENTLY`, `DO $$` plus `1` seed `INSERT INTO clinic_settings`) on every startup/serverless cold start, acquiring table locks in production. Meanwhile, `backend/scripts/runMigrations.js` only runs `hepziba_schema.sql`, `001`, `002`, and `005`—skipping `004` and `006`–`011`—and automatically seeds hardcoded default credentials (`Admin@12345`, `Doctor@12345`).
- **Exploit / Failure Scenario:** Concurrent Vercel cold starts contend on `ACCESS EXCLUSIVE`/`SHARE` table locks and exceed `connectionTimeoutMillis: 10000`. Running `runMigrations.js` leaves a database missing `006`–`010` objects (failing `SCHEMA_STRICT` startup) and introduces known default admin/doctor passwords.
- **Remediation:**
```js
// backend/db.js — only run ensureStatements when explicitly opted in (dev/local)
const autoEnsure = process.env.DB_AUTO_ENSURE === '1' ||
  (process.env.DB_AUTO_ENSURE !== '0' && process.env.NODE_ENV !== 'production');
const ensureFailures = [];
if (autoEnsure) {
  for (let i = 0; i < ensureStatements.length; i += 1) {
    try { await pool.query(ensureStatements[i]); }
    catch (err) { ensureFailures.push({ index: i + 1, message: err?.message || String(err) }); }
  }
}
```
Update `backend/scripts/runMigrations.js` to apply `004`, `006`, `007`, `008`, `009`, `010`, and `011` inside transactions, and remove the hardcoded `Admin@12345`/`Doctor@12345` seed block (requiring explicit `SEED_ADMIN_PASSWORD`/`SEED_DOCTOR_PASSWORD` env vars when seeding is requested).

### `[Medium] [Data Integrity, Migrations & Schema Safety] Backend: Unbounded Retention in refresh_tokens and revoked_access_tokens`
- **Location:** `backend/sql/005_session_tokens.sql:5-26`, `backend/auth/sessionTokens.js:44-169`
- **Root Cause:** Rows inserted into `refresh_tokens` (on every login/refresh) and `revoked_access_tokens` (on every logout) are never purged once `expires_at < NOW()`.
- **Exploit / Failure Scenario:** Unbounded table and index growth degrades `isAccessRevoked` (`roleAuth` runs it on every authenticated API request) and `rotateRefreshToken` query latency and increases DB storage costs.
- **Remediation:**
```js
// backend/auth/sessionTokens.js
async function pruneExpiredTokens() {
  await pool.query(`DELETE FROM revoked_access_tokens WHERE expires_at < NOW()`);
  await pool.query(`DELETE FROM refresh_tokens WHERE expires_at < NOW() - INTERVAL '7 days'`);
}
```
Invoke `pruneExpiredTokens()` from a daily maintenance cron endpoint/worker.

### `[Medium] [Observability, Logging & Auditability] Backend: Plaintext OTP Codes and Seed Credentials Logged When NODE_ENV !== 'production'`
- **Location:** `backend/auth/authController.js:161-163,338-340,416-418`, `backend/mailer/mailer.js:89-94,111-117,166-176`, `backend/scripts/createAdmin.js:35-43`, `backend/scripts/runMigrations.js:85,99`
- **Root Cause:** Whenever `NODE_ENV !== 'production'` (including unset `NODE_ENV` or `staging`), `authController.js` and `mailer.js` print live 6-digit verification and password-reset codes to `console.log`, and `mailer.js` prints generated Ethereal SMTP credentials (`SMTP_PASS`). `createAdmin.js` also falls back to `'Admin@12345'` and logs the plaintext password.
- **Exploit / Failure Scenario:** Any staging/preview environment or deployment omitting `NODE_ENV=production` leaks live OTP reset/verification codes into centralized logs, allowing anyone with log access to hijack user accounts.
- **Remediation:**
```js
// backend/mailer/mailer.js & backend/auth/authController.js
// Remove logDevCode() and all `[dev] ... code` console.log statements;
// only log delivery metadata (never OTP digits or SMTP/seed passwords):
function logDevPreviewUrl(info) {
  if (process.env.NODE_ENV === 'development' && process.env.DEBUG_MAIL === '1' && nodemailer.getTestMessageUrl) {
    console.log('Ethereal preview URL:', nodemailer.getTestMessageUrl(info));
  }
}
```
In `backend/scripts/createAdmin.js`, require all 3 CLI arguments (`if (!args[0] || !args[1] || !args[2]) process.exit(1)`) and stop printing the plaintext password.

### `[Medium] [Business Logic & State Integrity] Backend: Prescriptions Allowed on Cancelled Appointments and Numeric Bounds Gaps Across Controllers`
- **Location:** `backend/prescriptions/prescriptionController.js:71-78,192`, `backend/doctors/doctorController.js:97-112`, `backend/billing/billingController.js:48-100`, `backend/inventory/inventoryController.js:60-152`
- **Root Cause:** `createPrescription` selects `appointments WHERE id=$1 AND doctor_id=$2` without checking `status <> 'cancelled'`, and `getByAppointment` returns only `LIMIT 1` if multiple prescriptions are created for the same appointment. Meanwhile, `doctorController.getAppointment` does not validate `Number.isInteger(Number(req.params.id))`, and integer IDs/quantities/money values across controllers lack PostgreSQL 32-bit `INTEGER` upper bounds (`<= 2147483647`), array length caps (`items.length`), and strict `NUMERIC(12,2)` / `YYYY-MM-DD` date checks.
- **Exploit / Failure Scenario:** Passing `/doctors/appointments/abc`, `/patients/9999999999`, `mrp: "9999999999999"`, or `expiry_date: "999999-01-01"` triggers unhandled PostgreSQL `22P02`/`22003` or `RangeError` crashes (HTTP 500); writing a prescription on a cancelled visit sends a misleading `'Prescription ready'` notification to the patient.
- **Remediation:**
```js
// backend/prescriptions/prescriptionController.js
const appQ = await client.query(
  `SELECT id, patient_id, status FROM appointments WHERE id=$1 AND doctor_id=$2`,
  [appointmentIdNum, doctor_id]
);
if (!appQ.rows.length) {
  await client.query('ROLLBACK');
  return res.status(404).json({ error: 'Appointment not found or not assigned' });
}
if (String(appQ.rows[0].status).toLowerCase() === 'cancelled') {
  await client.query('ROLLBACK');
  return res.status(409).json({ error: 'Cannot create a prescription for a cancelled appointment' });
}

// Shared helper (utils/validation.js) for :id and positive 32-bit PG ints:
function parsePgIntId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 2147483647 ? n : null;
}
```
Use `parsePgIntId(req.params.id)` in `doctorController.getAppointment` and all `:id` route handlers, cap `items.length <= 200`, and cap `moneyToCents` results at `<= 99999999999` (`NUMERIC(12,2)` safe).

### `[Medium] [Application Security & Trust Boundaries] Doctor-Admin Web: Unescaped Template Interpolations, Incomplete escapeHtml, and Same-Origin document.write in Print Utilities`
- **Location:** `frontend/doctor-admin-web/src/utils/invoicePrint.ts:26-44,88,92,95,145-159`, `frontend/doctor-admin-web/src/utils/prescriptionPrint.ts:26-60`
- **Root Cause:** `printInvoice` and `printPrescription` open a same-origin `about:blank` window (`window.open('', '_blank', ...)` — which shares `window.opener` and `localStorage` access with the staff portal) and write concatenated HTML via `win.document.write(html)`. In `invoicePrint.ts:26`, `item.quantity` (typed `number | string` in `src/types.ts:166`) is interpolated directly without `escapeHtml` or `Number(...)`, as are `invoice.id`, `invoice.patient_age`, and `invoice.appointment_id` (`lines 42, 88, 92, 95`) and `appointment.id` (`prescriptionPrint.ts:27, 35`). Furthermore, `escapeHtml` (`invoicePrint.ts:153-159`, `prescriptionPrint.ts:53-59`) omits single-quote (`'`) escaping and throws a `TypeError` if passed a non-string at runtime (`value.replace`).
- **Exploit / Failure Scenario:** Any unvalidated or non-numeric string reaching `item.quantity` (for instance via client preview or corrupted data) or any future attribute interpolation using single quotes breaks out of the HTML context into active JavaScript inside the same-origin print popup, gaining direct access to `window.opener` and staff tokens in `localStorage`.
- **Remediation:**
```ts
// frontend/doctor-admin-web/src/utils/invoicePrint.ts (and mirror in prescriptionPrint.ts)
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const qty = Math.max(1, Math.trunc(Number(item.quantity) || 1));
const invoiceId = Math.trunc(Number(invoice.id) || 0);
const patientAge = invoice.patient_age ? Math.trunc(Number(invoice.patient_age) || 0) : 0;
const apptId = invoice.appointment_id ? Math.trunc(Number(invoice.appointment_id) || 0) : 0;

// Include <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
// Remove inline `onclick="window.print()"` in BOTH `invoicePrint.ts:138` and `prescriptionPrint.ts:41`,
// and add `class="print-btn"` to `<button class="print-btn">Print / Save PDF</button>` in `prescriptionPrint.ts:41`.
// Note: `about:blank` shares the opener origin, so pair `win.opener = null` with `noopener` in `window.open`
// (`window.open('', '_blank', 'width=850,height=950,noopener')`) and strict CSP + escaping rather than
// assuming `about:blank` provides storage isolation.
if (!win) {
  window.print();
  return;
}
win.opener = null;
win.document.write(html);
win.document.close();
win.document.querySelector('.print-btn')?.addEventListener('click', () => win.print());
win.focus();
```

### `[Medium] [Dependency, Supply Chain & License Risk] Cross-Repo: Root .gitignore Ignores Lockfiles Across All Three Packages, Concatenates Patterns, and Leaves Tracked Artifacts & Package Hygiene Gaps`
- **Location:** `.gitignore:21,49`, `hepziba_backup_20261013.dump`, `backend/package.json:17-18`, `frontend/doctor-admin-web/pid.txt:1`, `frontend/doctor-admin-web/.gitignore:1-24`, `frontend/doctor-admin-web/package.json:12-31`, `frontend/patient-mobile/.gitignore:31,42-45`, `frontend/patient-mobile/package.json:12-46`
- **Root Cause:**
  1. Root `.gitignore:21` ignores `package-lock.json` globally across `backend`, `frontend/doctor-admin-web`, and `frontend/patient-mobile`, while all three `package.json` manifests use floating `^`/`~` version ranges—making CI/Vercel/EAS builds non-reproducible.
  2. Root `.gitignore:49` concatenates `.thumbs.dbrep/CLIENT_COMMUNICATION_STRATEGY.md` without a newline, breaking both ignore patterns, and `*.dump` is not ignored while a 0-byte `hepziba_backup_20261013.dump` is tracked in git (`HEAD`).
  3. `frontend/doctor-admin-web/pid.txt` (`36655`) is tracked in git, and `frontend/doctor-admin-web/.gitignore` omits `.env` and `pid.txt` (relying solely on the root `.gitignore`).
  4. `frontend/patient-mobile/.gitignore` omits `.env` and `ServiceAccount.json` (only ignoring `.env*.local`, `hepziba.json`, and `google-services.json`).
  5. `backend/package.json:17-18` declares both `bcrypt` (`^6.0.0`) and unused `bcryptjs` (`^3.0.3`, zero imports anywhere in `backend/`).
- **Exploit / Failure Scenario:** Fresh builds pull unreviewed minor/patch releases; future `.dump` exports containing patient PHI risk accidental commit; and splitting `doctor-admin-web` or `patient-mobile` out of the monorepo loses root `.gitignore` protection for `.env` and `ServiceAccount.json`.
- **Remediation:**
```gitignore
# .gitignore (remove `package-lock.json` from line 21, fix line 49 newline, ignore DB dumps)
Thumbs.db
.thumbs.db
rep/CLIENT_COMMUNICATION_STRATEGY.md
*.dump

# frontend/doctor-admin-web/.gitignore (append)
.env
.env.*
!.env.example
pid.txt
```
```bash
cd backend && npm uninstall bcryptjs
git rm hepziba_backup_20261013.dump
git rm --cached frontend/doctor-admin-web/pid.txt
git add backend/package-lock.json frontend/doctor-admin-web/package-lock.json frontend/patient-mobile/package-lock.json
```

### `[Medium] [Business Logic & State Integrity] Doctor-Admin Web: Billing Line Quantity Mismatch (0 Displays Rs 0.00 but Submits 1), Hardcoded Unit 'strip', and Unvalidated Stock Input`
- **Location:** `frontend/doctor-admin-web/src/components/AdminPanel.tsx:185-189,604,736`
- **Root Cause:** `billTotal` (`AdminPanel.tsx:185-189`) computes `(Number(l.quantity) || 0)`, so entering `0` displays `₹0.00` in the billing summary; on submit (`line 736`), however, `quantity: Number(l.quantity) || 1` silently coerces `0` or non-numeric input to `1`. Line 736 also hardcodes `unit: 'strip'` instead of preserving the inventory item's actual unit (`tablets`, `bottles`, `vials`, `pcs`), and inventory creation (`line 604`) coerces invalid/negative `newItem.stock` inputs via `Number(newItem.stock) || 0`.
- **Exploit / Failure Scenario:** Staff enter `0` or clear a quantity box, see `₹0.00` in the UI total, and click `Create invoice`, unexpectedly charging the patient for `1 × MRP` and decrementing 1 unit from inventory; printed invoices also misstate units (e.g., `"1 strip"` for a `"bottle"` of inhaler/syrup).
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/AdminPanel.tsx
const [billLines, setBillLines] = useState<Array<{ medicine_name: string; quantity: string; mrp: string; unit?: string }>>([
  { medicine_name: '', quantity: '1', mrp: '', unit: 'pcs' },
]);

// When picking from inventory:
setBillLines((p) =>
  p.map((r, i) =>
    i === idx
      ? { ...r, medicine_name: m.name, mrp: m.mrp ? String(m.mrp) : r.mrp, unit: m.unit || 'pcs' }
      : r,
  ),
);

// On invoice submit:
const items = billLines.map((l, idx) => {
  const qty = Number(l.quantity);
  if (!l.medicine_name.trim() || !l.mrp.trim()) {
    throw new Error(`Line ${idx + 1} needs a medicine name and MRP.`);
  }
  if (!Number.isInteger(qty) || qty < 1) {
    throw new Error(`Line ${idx + 1} quantity must be a whole number of 1 or more.`);
  }
  const mrpNum = Number(l.mrp);
  if (!Number.isFinite(mrpNum) || mrpNum < 0) {
    throw new Error(`Line ${idx + 1} MRP must be a non-negative amount.`);
  }
  return { medicine_name: l.medicine_name.trim(), quantity: qty, mrp: l.mrp.trim(), unit: l.unit || 'pcs' };
});

// On inventory add:
const rawStock = newItem.stock.trim();
const parsedStock = rawStock === '' ? 0 : Number(rawStock);
if (!Number.isInteger(parsedStock) || parsedStock < 0) {
  throw new Error('Opening stock must be a whole number (0 or more).');
}
```

### `[Medium] [Concurrency, Distributed State & Thread Safety] Doctor-Admin Web: Inventory Stepper Overwrites Concurrent Stock Changes Using Stale Absolute Counts`
- **Location:** `frontend/doctor-admin-web/src/components/AdminPanel.tsx:565-571`
- **Root Cause:** The inventory `−` and `+` stepper buttons compute `Math.max(0, i.stock - 1)` and `i.stock + 1` from stale client state and call `updateInventoryItem(i.id, { stock: ... })` (`PUT /inventory/:id`). Although `backend/inventory/inventoryController.js:116` supports atomic relative increments via `{ restock: n }`, the frontend sends absolute `stock` overrides for both `+` and `−`.
- **Exploit / Failure Scenario:** While Admin A views an inventory list showing `stock = 20`, Admin B creates an invoice selling 4 units (atomically decrementing DB `stock` to `16` via `POST /billing/invoices`). Admin A taps `+` to add 1 returned strip; the client sends `{ stock: 21 }`, silently overwriting `16` with `21` and losing the 4-unit deduction (inventory drift).
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/AdminPanel.tsx
<div className="stepper" aria-label={`${i.name} stock`}>
  <button
    disabled={!!busy || i.stock <= 0}
    aria-label="Decrease stock"
    onClick={() => run(`inv-${i.id}-dec`, () => updateInventoryItem(i.id, { stock: Math.max(0, i.stock - 1) }))}
  >
    −
  </button>
  <strong>{i.stock}</strong>
  <button
    disabled={!!busy}
    aria-label="Increase stock"
    onClick={() => run(`inv-${i.id}-inc`, () => updateInventoryItem(i.id, { restock: 1 }))}
  >
    +
  </button>
</div>
```
*(Also extend `PUT /inventory/:id` to support an atomic negative `{ delta: -1 }` with `WHERE id = $1 AND stock + $2 >= 0` so decrementing is atomic as well.)*

### `[Medium] [Business Logic & State Integrity] Doctor-Admin Web: AdminBookingModal Defaults Appointment Time to UTC Instead of Local Time and DoctorPanel Permits Invalid Terminal Actions`
- **Location:** `frontend/doctor-admin-web/src/components/AdminBookingModal.tsx:16-22`, `frontend/doctor-admin-web/src/components/DoctorPanel.tsx:223-227,318-323,414-435`
- **Root Cause:** `AdminBookingModal.tsx:16-22` calls `d.setHours(10, 0, 0, 0)` (intended 10:00 AM local clinic time) and then formats it with `d.toISOString().slice(0, 16)`, converting local time to UTC before passing it to `<input type="datetime-local">` (which interprets values in local time). Separately, `DoctorPanel.tsx` keeps the status `<select>` (`confirmed`, `done`, `cancelled`), `Update Status`, and `Save Prescription` buttons enabled even when `selected.status` is already terminal (`done` or `cancelled`), conflicting with `backend/utils/appointmentStatus.js` (`409 Conflict`).
- **Exploit / Failure Scenario:** In the clinic's IST (`+05:30`) timezone, opening the walk-in booking modal defaults the appointment slot to **04:30 AM** instead of 10:00 AM; staff clicking confirm without noticing book patients at 04:30 AM. In `DoctorPanel`, doctors attempting to revert a `done` visit hit unhandled `409` failures or can attempt prescriptions on `cancelled` visits.
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/AdminBookingModal.tsx
const [scheduledAt, setScheduledAt] = useState(() => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
});
```
```tsx
// frontend/doctor-admin-web/src/components/DoctorPanel.tsx
const currentStatus = selected ? normalizeStatus(selected.status) : '';
const isTerminal = currentStatus === 'done' || currentStatus === 'cancelled';

<select
  value={status}
  onChange={(e) => setStatus(e.target.value)}
  aria-label="Visit status"
  disabled={isTerminal}
>
  <option value="confirmed">confirmed</option>
  <option value="done">done</option>
  <option value="cancelled">cancelled</option>
</select>
```

### `[Medium] [Business Logic & State Integrity] Doctor-Admin Web: Staff Accounts List Hides Doctors/Admins Beyond User ID 50 When First 50 Users Are Patients`
- **Location:** `frontend/doctor-admin-web/src/components/AdminPanel.tsx:153-163,450-482`, `frontend/doctor-admin-web/src/hooks/useAdminData.ts:12,58`
- **Root Cause:** `GET /admin/users` orders rows by `id ASC` (`backend/admin/adminController.js:35`), and `useAdminData` loads only `limit=50&offset=0`. `AdminPanel` filters `users` client-side by `role` (`doctors` / `admins`, `AdminPanel.tsx:153-163`). When `acctRows.length === 0`, lines `450-482` render `<EmptyState />` and skip rendering the `"Load more accounts"` button (`hasMore.users` is inside the `else` branch).
- **Exploit / Failure Scenario:** If the database has 50+ patient users created before a doctor or admin account (higher `user.id`), the first 50 users returned by `/admin/users` are all patients. Both the `Doctors` and `Admins` tabs show `"No accounts in this group yet."` with no `"Load more accounts"` button, making staff accounts invisible and preventing deactivation/reactivation.
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/AdminPanel.tsx — move Load more outside the empty check
// (and prefer querying /admin/users?role=doctor and /admin/users?role=admin directly)
{acctRows.length === 0 ? (
  <EmptyState message="No accounts in this group in the loaded batch." />
) : (
  acctRows.map((r, idx) => {
    const u = r as unknown as { id: number; name: string; email?: string; role: string; active?: boolean };
    return (
      <div key={u.id ?? idx} className="acctRow">
        <div className="who">
          <strong>{u.name}<span className={`roleTag ${u.role}`}>{u.role}</span></strong>
          <span>{u.email}{u.active === false ? ' · deactivated' : ''}</span>
        </div>
        <button className="ghostBtn" disabled={!!busy}
          onClick={() => run(`u-${u.id}`, () => toggleUserActive(u.id, !(u.active !== false)))}>
          {u.active === false ? 'Reactivate' : 'Deactivate'}
        </button>
      </div>
    );
  })
)}
{hasMore.users && (
  <div style={{ marginTop: 12, textAlign: 'center' }}>
    <button type="button" className="ghostBtn" onClick={() => void loadMore('users')} disabled={loadingMore !== null}>
      {loadingMore === 'users' ? 'Loading more…' : 'Load more accounts'}
    </button>
  </div>
)}
```

### `[Medium] [Observability, Logging & Auditability] Doctor-Admin Web: Silent Error Swallowing Corrupts Patient Edit Forms, Hides Prescription Load Failures, and Persists Rejected Settings`
- **Location:** `frontend/doctor-admin-web/src/components/PatientManagement.tsx:177-186`, `frontend/doctor-admin-web/src/components/DoctorPanel.tsx:108-112,173`, `frontend/doctor-admin-web/src/components/ClinicHoursSettings.tsx:44-45,72-78`, `frontend/doctor-admin-web/src/hooks/useAdminData.ts:103-105`, `frontend/doctor-admin-web/src/components/AdminBookingModal.tsx:43`
- **Root Cause:** `PatientManagement.tsx:177-186` (`openEdit`) silently catches errors on `GET /patients/${pid}?reveal=contact` and falls back to the masked list row, populating `editForm.mobile` (`XXXXXX3210`) and `editForm.aadhar_number` (`XXXX-XXXX-1234`). `DoctorPanel.tsx:108-112` treats all `getPrescription(selectedId)` errors identically to `404`. `ClinicHoursSettings.tsx:44-45` ignores `GET /admin/settings` failures and lines 72-78 cache rejected `POST /admin/settings` payloads into `localStorage`. `useAdminData.ts:103-105` and `AdminBookingModal.tsx:43` silently drop `/appointments/catalog/doctors` rejections.
- **Exploit / Failure Scenario:** On a transient 503/network glitch, `openEdit` pre-fills masked strings into the edit form so saving vitals fails validation; doctors see `"No prescription saved for this visit yet"` when prescription fetch returns 500 (risking duplicate prescriptions); and rejected clinic hours remain cached in `localStorage`.
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/PatientManagement.tsx
const openEdit = async (p: Patient) => {
  const pid = (p as Patient & { patient_id?: number }).patient_id ?? p.id;
  setError('');
  setSuccess('');
  try {
    const res = await apiClient.get<Patient>(`/patients/${pid}`, {
      params: { reveal: 'contact' },
    });
    const full = { ...p, ...res.data };
    setEditForm({
      name: full.name ?? '',
      email: full.email ?? '',
      age: full.age !== undefined && full.age !== null ? String(full.age) : '',
      sex: full.sex ?? 'Male',
      mobile: full.mobile ?? '',
      address: full.address ?? '',
      aadhar_number: full.aadhar_number ?? '',
      height_cm: full.height_cm !== undefined && full.height_cm !== null ? String(full.height_cm) : '',
      weight_kg: full.weight_kg !== undefined && full.weight_kg !== null ? String(full.weight_kg) : '',
      bp: full.bp ?? '',
      spo2: full.spo2 !== undefined && full.spo2 !== null ? String(full.spo2) : '',
    });
    setEditing(full);
  } catch (err) {
    setError(apiErrorMessage(err, 'Failed to load full patient record for editing'));
  }
};
```
In `ClinicHoursSettings.tsx`, remove `localStorage.setItem(STORAGE_KEY, ...)` from the `catch` block and display the API error; in `DoctorPanel.tsx`, only treat `404` as "no prescription yet" and surface `5xx`/network errors.

### `[Medium] [Accessibility (a11y) & Client UX Resilience] Doctor-Admin Web: Modals Lack Focus Trapping, Escape Handling, Close Labels, and Form Label Associations`
- **Location:** `frontend/doctor-admin-web/src/components/EHRModal.tsx:99-156`, `frontend/doctor-admin-web/src/components/AdminBookingModal.tsx:79-147`, `frontend/doctor-admin-web/src/components/PatientManagement.tsx:379-708`
- **Root Cause:** All four dialogs (`EHRModal`, `AdminBookingModal`, Walk-in Registration, Edit Patient) use `role="dialog" aria-modal="true"` without `Escape` key dismissal, initial focus management, `Tab`/`Shift+Tab` focus trapping, or focus restoration upon close; close buttons render raw `"✕"` without `aria-label="Close"`. `AdminBookingModal.tsx:97-138` and `PatientManagement.tsx:390-690` place `<label>` as a sibling of `<input>`/`<select>` with no `htmlFor`/`id`. `EHRModal.tsx:120-156` renders tab buttons without `role="tablist"`, `role="tab"`, `aria-selected`, or `role="tabpanel"`.
- **Exploit / Failure Scenario:** Keyboard-only and screen-reader clinic staff tab behind modal backdrops onto background controls, cannot close dialogs via `Escape`, hear unlabelled `"edit text"` inputs for critical clinical vitals (`SpO2`, `BP`, `Aadhaar`), and get no tab selection state in `EHRModal`.
- **Remediation:**
```ts
// frontend/doctor-admin-web/src/hooks/useDialogA11y.ts
import { useEffect, type RefObject } from 'react';

export function useDialogA11y(open: boolean, dialogRef: RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const el = dialogRef.current;
    const focusables = () =>
      Array.from(
        el?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    focusables()[0]?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        const nodes = focusables();
        if (!nodes.length) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocus?.focus?.();
    };
  }, [open, dialogRef, onClose]);
}
```
Wire `useDialogA11y`, `aria-label="Close dialog"`, `htmlFor`/`id` bindings, and `tablist`/`tab`/`tabpanel` attributes across all four modals.

### `[Medium] [Architecture, Maintainability & Coupling] Doctor-Admin Web: God Components, Dead BillingPanel Code, Unused React Query Provider, and Unsafe Production API URL Fallback`
- **Location:** `frontend/doctor-admin-web/src/components/AdminPanel.tsx:1-822`, `frontend/doctor-admin-web/src/components/BillingPanel.tsx:1-494`, `frontend/doctor-admin-web/src/components/PatientManagement.tsx:1-711`, `frontend/doctor-admin-web/src/main.tsx:4-11`, `frontend/doctor-admin-web/src/utils/apiClient.ts:3-4`
- **Root Cause:** `AdminPanel.tsx` (822 lines) and `PatientManagement.tsx` (711 lines) couple polling, currency logic, and 5 sub-views/modals; `BillingPanel.tsx` (494 lines) is unreferenced dead code using floating-point math (`(mrp * qty).toFixed(2)`); `@tanstack/react-query` is mounted in `main.tsx` while unused everywhere; manual `useEffect` loaders lack `AbortController` cleanup and there is no React `ErrorBoundary`; and `apiClient.ts:3-4` silently falls back to `'http://localhost:3000'` even in production builds (`import.meta.env.PROD`).
- **Exploit / Failure Scenario:** Missing `VITE_API_BASE_URL` during CI/Vercel build ships a broken production portal sending staff credentials to `http://localhost:3000`; any runtime render exception crashes the portal to a blank screen; and engineers updating `BillingPanel.tsx` modify dead code.
- **Remediation:** Delete unused `BillingPanel.tsx`, split `AdminPanel.tsx` sub-views into focused components, remove unused `@tanstack/react-query` (or adopt it consistently), add a root `ErrorBoundary`, and fail fast in production when `VITE_API_BASE_URL` is missing or non-HTTPS:
```ts
// frontend/doctor-admin-web/src/utils/apiClient.ts
const rawBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
if (import.meta.env.PROD && (!rawBaseUrl || !/^https:\/\//i.test(rawBaseUrl))) {
  throw new Error('VITE_API_BASE_URL must be configured as an https:// URL in production.');
}
export const API_BASE_URL = rawBaseUrl || 'http://localhost:3000';
```

### `[Medium] [Testability & Edge-Case Coverage] Doctor-Admin Web: Zero Automated Tests and Midnight-Stale Date Filters`
- **Location:** `frontend/doctor-admin-web/package.json:6-11`, `frontend/doctor-admin-web/src/components/DoctorPanel.tsx:74-81`, `frontend/doctor-admin-web/src/components/AdminPanel.tsx:123`
- **Root Cause:** `frontend/doctor-admin-web` has no `test` script, test runner, or test files, leaving token refresh locking, `RequireRole` guards, `invoicePrint`/`prescriptionPrint` escaping, cents math, and `formatDateOnly` untested. Furthermore, `DoctorPanel.tsx:74-81` and `AdminPanel.tsx:123` capture `new Date().toDateString()` directly during render/`useMemo` without clock injection or a midnight rollover timer.
- **Exploit / Failure Scenario:** Regressions like the `RequireRole` infinite loop or `Decline` message bug ship undetected. Additionally, if a clinic workstation stays open overnight, `"Today"` appointment counts and filters remain stuck on yesterday's date until manual page reload.
- **Remediation:** Add Vitest + Testing Library (`"test": "vitest run"`), and extract a reactive `useTodayKey()` hook accepting an injectable clock (hoisting `defaultNow` outside the hook so the 60s interval is not torn down on every 10s poll render):
```ts
// frontend/doctor-admin-web/src/hooks/useTodayKey.ts
import { useEffect, useState } from 'react';

const defaultNow = () => new Date();

export function useTodayKey(nowFn: () => Date = defaultNow): string {
  const [today, setToday] = useState(() => nowFn().toDateString());
  useEffect(() => {
    const sync = () => setToday(nowFn().toDateString());
    const id = setInterval(sync, 60_000);
    document.addEventListener('visibilitychange', sync);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [nowFn]);
  return today;
}
```

### `[Medium] [Business Logic & State Integrity] Patient Mobile: Profile Photo Local URI Fallback Violates Backend https:// Contract and Blocks All Profile Saves`
- **Location:** `frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:761-784,816,1551-1555,1916-1956`, `backend/patients/patientController.js:4-17`
- **Root Cause:** When `CLOUDINARY_UPLOAD_URL` is unset (default in `.env.example`, `eas.json` `preview`/`production`) or when an upload fails offline (`PatientHomeScreen.tsx:776-779`), `pickProfilePhoto` stores the device's local `file://` or `blob:` URI into `profileDraft.photo_url` and tells the user `"Photo selected. It will be saved with your profile."` (`line 768`). However, `backend/patients/patientController.js:4-17` rejects any `photo_url` whose protocol is not `https:` (`400 photo_url must be a valid https:// URL.`).
- **Exploit / Failure Scenario:** Any patient who picks a photo when Cloudinary is unconfigured or offline gets a `400` error upon tapping **Save Profile**. Worse, because `profileDraft.photo_url` now holds the local URI, every subsequent attempt to save unrelated profile fields (mobile, age, address, vitals) also fails until the app is reloaded.
- **Remediation:**
```ts
// frontend/patient-mobile/src/screens/PatientHomeScreen.tsx (inside saveProfile)
const remotePhotoUrl = /^https:\/\//i.test(profileDraft.photo_url.trim())
  ? profileDraft.photo_url.trim()
  : undefined;

await apiPut('/patients/me', {
  // ...
  photo_url: remotePhotoUrl,
  // ...
});
```
Also add an `AbortController` timeout to web Cloudinary uploads and inform the user when remote photo upload is unavailable instead of saving a local URI into `profileDraft.photo_url`.

### `[Medium] [Resilience, Reliability & Fault Tolerance] Patient Mobile: Static Service Worker Cache Name (hepziba-shell-v1) Prevents PWA Updates and Retains Stale Bundles`
- **Location:** `frontend/patient-mobile/public/sw.js:2,16-57,72-86`, `frontend/patient-mobile/scripts/postexport-pwa.mjs:18-35`
- **Root Cause:** `public/sw.js:2` hardcodes `CACHE_NAME = 'hepziba-shell-v1'`, and `scripts/postexport-pwa.mjs` copies `public/sw.js` to `dist/sw.js` verbatim without injecting a build hash. Because `sw.js` remains byte-identical across releases, browsers never detect a new Service Worker (`updatefound` never fires), old `/_expo/static/` bundles remain in `hepziba-shell-v1` indefinitely, and `sw.js:76` caches any `response.ok` navigation response under `'/'` without verifying `content-type: text/html`.
- **Exploit / Failure Scenario:** Returning PWA users stay stuck on outdated JS bundles indefinitely after production deployments; captive portals returning HTTP 200 HTML/non-HTML login pages overwrite the cached `'/'` app shell; and stale JS chunk references cause blank-screen boot failures offline.
- **Remediation:**
```js
// frontend/patient-mobile/scripts/postexport-pwa.mjs
import crypto from 'node:crypto';
const buildHash = crypto.createHash('sha256').update(JSON.stringify(pwaAssets)).digest('hex').slice(0, 12);
const swDistPath = path.join(distDir, 'sw.js');
if (fs.existsSync(swDistPath)) {
  const swSource = fs.readFileSync(swDistPath, 'utf8')
    .replace(/const CACHE_NAME = '[^']+';/, `const CACHE_NAME = 'hepziba-shell-${buildHash}';`);
  fs.writeFileSync(swDistPath, swSource, 'utf8');
}
```
```js
// frontend/patient-mobile/public/sw.js (inside navigate handler)
const contentType = response.headers.get('content-type') || '';
if (response.ok && contentType.includes('text/html')) {
  const cache = await caches.open(CACHE_NAME);
  await cache.put('/', response.clone());
}
```

### `[Medium] [Resilience, Reliability & Fault Tolerance] Patient Mobile: Unbounded fetch() Calls in AuthScreen and App.tsx Logout Hang UI on Flaky Networks`
- **Location:** `frontend/patient-mobile/src/screens/AuthScreen.tsx:148-246,297`, `frontend/patient-mobile/App.tsx:163-215`
- **Root Cause:** Six of the seven `fetch()` calls in `AuthScreen.tsx` (`/auth/register/patient`, `/auth/verify-email`, `/auth/login` x2, `/auth/reset-password`, `/auth/resend-verification`) bypass `apiClient.ts` and configure no `AbortController` timeout (only `/auth/forgot-password` at lines 191-210 has a 25s timeout). Similarly, `App.tsx:163-215` (`handleLogout`) awaits `fetch` to `/patients/push-token` and `/auth/logout` with no timeout before clearing `setSession(null)` in `finally`.
- **Exploit / Failure Scenario:** On degraded clinic Wi-Fi, cellular dead zones, or captive portals, tapping Sign In, Register, Verify, or Log out leaves the UI blocked until the OS TCP socket times out (60–120+ seconds), and `loggingOutRef.current = true` prevents retrying logout.
- **Remediation:**
```ts
// Shared helper used by AuthScreen.tsx (15s) and App.tsx handleLogout (4s)
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request timed out. Check your connection and try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
```

### `[Medium] [Business Logic & State Integrity] Patient Mobile: loadAll() Wipes Cached Records on Partial Failures and Immediately Erases Confirmation Banners`
- **Location:** `frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:278-336,536-539,723-728,825-826`
- **Root Cause:** In `loadAll()` (`lines 294-319`), `offlineHits >= 3` aborts early, but if 1 or 2 of the 5 `Promise.allSettled` calls reject (or any number reject with HTTP 500 rather than a network error), `loadAll()` silently defaults failed results to `[]`/`null` (`setAppointments(appsData)` etc.) without setting `errorText`. Additionally, `submitBooking()` (`lines 723-728`) and `saveProfile()` (`lines 825-826`) call `setInfoText(...)` and immediately invoke `await loadAll()` (and `setTab('home')`), which triggers both `setInfoText('')` at line 281 and the `[tab]` `useEffect` at lines `536-539` (`setInfoText('')`), wiping the confirmation message.
- **Exploit / Failure Scenario:** On partial backend outages, existing appointments/prescriptions/invoices disappear from the UI with `"No appointments yet"` and zero error feedback. After booking an appointment or saving a profile, the confirmation banner vanishes in milliseconds before the patient can read it.
- **Remediation:** Update each state slice only when fulfilled, call `setTab('home')` **before** `setInfoText(...)` in `submitBooking()` (or guard the `[tab]` `useEffect` at `lines 536-539` when preserving a cross-tab confirmation), and preserve caller messages across `loadAll({ preserveMessages: true })`:
```ts
// frontend/patient-mobile/src/screens/PatientHomeScreen.tsx
const loadAll = useCallback(async (opts?: { preserveMessages?: boolean }) => {
  setLoading(true);
  if (!opts?.preserveMessages) {
    setErrorText('');
    setInfoText('');
  }
  // ...Promise.allSettled calls...
  if (apps.status === 'fulfilled' && Array.isArray(apps.value)) {
    setAppointments(apps.value);
    setHasMoreAppts(apps.value.length === BATCH_SIZE);
  }
  // Repeat guarded updates for docs, me, rx, bills; surface error if any rejected.
}, []);

// In submitBooking(): switch tab BEFORE setting confirmation so [tab] effect (lines 536-539) does not clear it:
setTab('home');
await loadAll({ preserveMessages: true });
setInfoText('Appointment booked successfully.');
```

### `[Medium] [Business Logic & State Integrity] Patient Mobile: Unmasked Aadhaar Rendered in Editable Input Alongside Masked Display, and Email Changes Desync Session`
- **Location:** `frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:287,807-825,1586-1601`
- **Root Cause:** `loadAll()` queries `/patients/me?reveal=contact` (`line 287`), placing the full 12-digit Aadhaar into `profileDraft.aadhar_number`. Although line 1587 renders `maskAadhaar(...)`, line 1590 immediately renders the unmasked 12-digit Aadhaar inside `<FormField>` right underneath it. In addition, `saveProfile()` allows editing `email` (`line 811`), which updates `users.email` on the backend without updating `session.user.email` in `tokenStore` or re-verifying the new address.
- **Exploit / Failure Scenario:** Shoulder-surfing or screenshots of the Profile tab expose the patient's full 12-digit Aadhaar despite the masked summary line; changing the email in Profile leaves cached `user.email` stale.
- **Remediation:**
```tsx
// frontend/patient-mobile/src/screens/PatientHomeScreen.tsx
<FormField
  label="Update Aadhaar (12 digits, leave blank to keep current)"
  value={profileDraft.aadhar_number}
  placeholder={maskAadhaar(profile?.aadhar_number || '')}
  onChangeText={(v) =>
    updateDraft(setProfileDraft, 'aadhar_number', v.replace(/\D/g, '').slice(0, 12))
  }
  keyboardType="numeric"
/>
```
Avoid passing `?reveal=contact` on automatic profile refreshes (only reveal on explicit user action) and route email changes through a verified email-change flow that updates/refreshes the stored session.

### `[Medium] [Architecture, Maintainability & Coupling] Patient Mobile: Monolithic 2,343-Line PatientHomeScreen God Component with Dead Code, Background Web Polling, and Wrong Android App Name`
- **Location:** `frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:1-2343` (dead `showBookModal` at `222,1873-1906`), `frontend/patient-mobile/src/screens/HomeScreen.tsx:1-144`, `frontend/patient-mobile/src/index.tsx:1-11`, `frontend/patient-mobile/app.json:4`, `frontend/patient-mobile/android/app/src/main/res/values/strings.xml:2`, `frontend/patient-mobile/App.tsx:427-441`
- **Root Cause:** `PatientHomeScreen.tsx` (2,343 lines) couples 5 full tabs, stack navigation, push lifecycle, 30s polling, PWA banners, image upload, form validation, and 80+ style definitions in one module; includes dead `showBookModal` state/UI (`lines 222, 1873-1906`); and leaves deprecated dead files (`HomeScreen.tsx`, `src/index.tsx`) in `src/`. Additionally, `PatientHomeScreen.tsx:524` checks `AppState.currentState !== 'active'` on web (where backgrounded tabs can remain `'active'` rather than checking `document.visibilityState === 'visible'`), `app.json:4` sets `"name": "patient-mobile"` (resulting in `strings.xml:2` showing `patient-mobile` as the Android launcher title), and `AuthScreen.tsx` owns the only OAuth deep-link listener (unmounted when `session` is truthy in `App.tsx`).
- **Exploit / Failure Scenario:** High regression risk on edits, wasted battery/API polling in background browser tabs, confusing `"patient-mobile"` launcher name on Android devices, and ignored deep links when a session is already active.
- **Remediation:** Split `PatientHomeScreen.tsx` into per-tab components (`HomeTab.tsx`, `BookTab.tsx`, `RecordsTab.tsx`, `ProfileTab.tsx`, `ClinicTab.tsx`) and hooks (`usePatientData.ts`, `usePushNotifications.ts`), remove dead `HomeScreen.tsx`/`src/index.tsx`/`showBookModal`, update `app.json` `"name": "Hepziba Clinic"` (and `strings.xml`), and guard web polling with `document.visibilityState`:
```ts
const isForeground = Platform.OS === 'web'
  ? typeof document !== 'undefined' && document.visibilityState === 'visible'
  : AppState.currentState === 'active';
if (!isForeground) return;
```

### `[Medium] [Testability & Edge-Case Coverage] Patient Mobile: Zero Automated Tests in patient-mobile`
- **Location:** `frontend/patient-mobile/package.json:5-11`
- **Root Cause:** `package.json` defines no `test` script and includes no test runner or component/DOM testing libraries. Critical client flows—`apiClient.ts` (single-flight 401 refresh, `RefreshTransientError` session preservation, `isJwtExpiringSoon`), `tokenStore.ts`, `AuthScreen.tsx` deep-link parsing, `PwaInstallPrompt.tsx`, and `PatientHomeScreen.tsx` validation/notification ownership checks—have zero automated test coverage.
- **Exploit / Failure Scenario:** Regressions in auth refresh, OAuth callback parsing, offline error handling, or booking validation ship undetected to mobile and PWA users.
- **Remediation:** Add `jest`, `jest-expo`, and `@testing-library/react-native` to `devDependencies` and configure `"test": "jest --watchAll=false"` in `frontend/patient-mobile/package.json`, starting with unit tests for `src/utils/apiClient.ts`, `src/utils/tokenStore.ts`, and `AuthScreen` deep-link validation:
```json
  "scripts": {
    "test": "jest --watchAll=false"
  }
```

### `[Medium] [Accessibility (a11y) & Client UX Resilience] Patient Mobile: Missing Accessibility Labels, Roles, Contrast, and Live-Region Error Announcements Across Auth and Patient Forms`
- **Location:** `frontend/patient-mobile/src/components/FormField.tsx:13-37`, `frontend/patient-mobile/src/screens/AuthScreen.tsx:287-450`, `frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:863-864,965-971,1254-1305,1463-1530,1865-1871`
- **Root Cause:** `FormField.tsx:13-37` omits `accessibilityLabel={label}` on `<TextInput>` and uses `COLOR.accent` (`#8EA7C5`) placeholder text on `#F7F5F2` (~2.2:1 contrast ratio, failing WCAG AA 4.5:1). `AuthScreen.tsx` inputs omit `accessibilityLabel` and `textContentType`/`autoComplete` autofill hints; `TouchableOpacity` actions omit `accessibilityRole="button"` and `accessibilityState`; and status/error texts omit `accessibilityLiveRegion` / `accessibilityRole="alert"`. `PatientHomeScreen.tsx` error/info banners (`lines 965-971`) omit `accessibilityLiveRegion="polite"` (and `errorText` uses `COLOR.text` `#2F3441` without error color or icon), web `<input type="date">` / `<input type="time">` (`lines 1254-1305`) have no `<label>`/`aria-label`, record cards (`lines 1463-1530`) omit `accessibilityRole="button"`, and `Tab` / `bottomTabs` (`lines 863-864, 1865-1871`) omit `accessibilityRole="tablist"` and tab `accessibilityLabel`.
- **Exploit / Failure Scenario:** Screen-reader (TalkBack/VoiceOver) and keyboard users cannot identify form inputs, hear validation/login failures, or navigate tabs reliably, while low-vision users cannot distinguish error banners or read low-contrast placeholders.
- **Remediation:**
```tsx
// frontend/patient-mobile/src/components/FormField.tsx
<TextInput
  accessibilityLabel={label}
  value={value}
  onChangeText={onChangeText}
  placeholderTextColor="#5A6577"
  ...
/>

// AuthScreen.tsx / PatientHomeScreen.tsx error banner
{!!errorText && (
  <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={s.errorText}>
    {errorText}
  </Text>
)}
```

### `[Medium] [Business Logic & State Integrity] Backend: Asymmetric Email Normalization Between Auth Routes and Walk-In / OAuth / Profile Controllers`
- **Location:** `backend/auth/authRoutes.js:11,18,22,27,49,52,68,76`, `backend/auth/authController.js:476-486`, `backend/patients/patientController.js:191,561,732`, `backend/doctors/doctorController.js:33`, `backend/admin/adminController.js:68`
- **Root Cause:** Every auth route in `backend/auth/authRoutes.js` (`/register/patient`, `/verify-email`, `/resend-verification`, `/login`, `/forgot-password`, `/reset-password`, `/register/doctor`, `/register/admin`) chains `express-validator`'s default `.normalizeEmail()`, which strips Gmail dots (`j.doe@gmail.com` -> `jdoe@gmail.com`), removes `+subaddress` tags (`j.doe+clinic@gmail.com` -> `jdoe@gmail.com`), and rewrites `@googlemail.com` to `@gmail.com`. In contrast, Google OAuth (`authController.js:477`), walk-in registration (`patientController.js:561`), patient/doctor profile updates (`patientController.js:191,732`, `doctorController.js:33`), and admin user updates (`adminController.js:68`) only apply `String(email).trim().toLowerCase()`.
- **Exploit / Failure Scenario:**
  1. **Login Lockout for Walk-In / Admin-Edited Gmail Accounts:** A walk-in patient registered with `j.doe@gmail.com` or `patient+hep@gmail.com` is saved literally in `users.email`. When the patient attempts `POST /auth/login` or `POST /auth/forgot-password`, `.normalizeEmail()` transforms the input to `jdoe@gmail.com` / `patient@gmail.com`, failing lookup (`401 Invalid credentials`).
  2. **Duplicate Patient Accounts on Google OAuth:** A patient who self-registers via `POST /auth/register/patient` as `j.doe@gmail.com` has `jdoe@gmail.com` stored in `users.email`. When they later sign in via Google OAuth, `findOrCreatePatientFromGooglePayload` queries literally for `j.doe@gmail.com`, misses the existing row, and creates a duplicate patient record with a separate `patient_code` and empty clinical history.
- **Remediation:** Extract a single shared `normalizeCanonicalEmail()` helper and apply it uniformly across `authRoutes.js` (via `.customSanitizer(normalizeCanonicalEmail)` instead of default `.normalizeEmail()`), `authController.js`, `patientController.js`, `doctorController.js`, and `adminController.js`:
```js
// backend/utils/email.js
const validator = require('validator');

function normalizeCanonicalEmail(raw) {
  if (raw === undefined || raw === null) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  // Preserve dots and +subaddresses so existing walk-in/Google emails match login queries,
  // while still canonicalizing case and domain aliases consistently everywhere.
  const normalized = validator.normalizeEmail(trimmed, {
    all_lowercase: true,
    gmail_lowercase: true,
    gmail_remove_dots: false,
    gmail_remove_subaddress: false,
    outlookdotcom_remove_subaddress: false,
    yahoo_remove_subaddress: false,
    icloud_remove_subaddress: false,
  });
  return normalized || trimmed.toLowerCase();
}

module.exports = { normalizeCanonicalEmail };
```
```js
// backend/auth/authRoutes.js — replace .normalizeEmail() with:
const { normalizeCanonicalEmail } = require('../utils/email');
body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail)
// And call normalizeCanonicalEmail(...) in findOrCreatePatientFromGooglePayload,
// patientController (registerWalkin, updateMe, updatePatientById), doctorController.updateMe, and adminController.updateUser.
```

---

## Low

### `[Low] [Testability & Edge-Case Coverage] Backend: npm test / npm run test:integration Fails on Node 22 Due to Directory Target`
- **Location:** `backend/package.json:10`
- **Root Cause:** `"test:integration": "node --test --test-concurrency=1 test/integration/"` specifies a directory with a trailing slash rather than a test file glob, causing Node v22.11.0 to attempt `require('.../backend/test/integration')` and fail with `MODULE_NOT_FOUND`, even though running `node --test --test-concurrency=1 test/integration/*.test.js` passes all 167 integration tests.
- **Exploit / Failure Scenario:** Automated CI or developer `npm test` runs fail immediately before executing any integration test.
- **Remediation:**
```json
// backend/package.json
  "scripts": {
    "start": "node index.js",
    "dev": "nodemon index.js",
    "test": "npm run test:unit && npm run test:integration",
    "test:unit": "node --test test/*.test.js",
    "test:integration": "node --test --test-concurrency=1 \"test/integration/*.test.js\""
  },
```

### `[Low] [Resilience, Reliability & Fault Tolerance] Backend: Missing Graceful Shutdown, Startup Pool Contention, and Unbounded Web Push Timeout`
- **Location:** `backend/index.js:11-41`, `backend/utils/push.js:230-237`
- **Root Cause:** `backend/index.js` does not capture the `http.Server` returned by `app.listen()` or register `SIGTERM`/`SIGINT` handlers to stop accepting requests, stop the reminder worker, and call `pool.end()`. It also opens a debug `pool.connect()` inside the `listen` callback, contending with `DB_POOL_MAX=1`. In `backend/utils/push.js`, `webpush.sendNotification` omits a `timeout` option.
- **Exploit / Failure Scenario:** Container restarts terminate in-flight requests/DB transactions mid-flight, and hung Web Push endpoints can stall notification workers indefinitely.
- **Remediation:**
```js
// backend/index.js
const server = app.listen(port, () => {
  console.log(`Backend API running on port ${port}`);
  startReminderWorker();
});

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  const { stopReminderWorker } = require('./utils/reminders');
  stopReminderWorker();
  server.close(async () => {
    try { await pool.end(); } finally { process.exit(0); }
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
```
And pass `timeout: 10_000` in `webpush.sendNotification(sub, webPayload, { timeout: 10_000, vapidDetails: ... })` inside `backend/utils/push.js:230`.

### `[Low] [Observability, Logging & Auditability] Backend: Missing Request Correlation, Silent Catch Blocks, and Missing Audit Trail for Admin Mutations`
- **Location:** `backend/app.js:36-41`, `backend/auth/authController.js:820`, `backend/utils/push.js:201,240`, `backend/patients/patientController.js:44,75`, `backend/admin/adminController.js:65-174`, `backend/billing/billingController.js:351-368`
- **Root Cause:** No `requestId` correlation middleware is attached to Express requests; multiple DB queries discard errors via `.catch(() => {})` or `.catch(() => null)`; and admin user deactivation, role changes, clinic settings edits, and invoice `paid -> unpaid` reversals write no audit trail.
- **Exploit / Failure Scenario:** Concurrent production errors cannot be traced to a request ID, silent DB token-cleanup failures go unnoticed, and sensitive admin/billing state changes lack accountability logs.
- **Remediation:**
```js
// backend/app.js (mount before routes)
const crypto = require('crypto');
app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
});
```
Replace `.catch(() => {})` in `authController.js`, `push.js`, and `patientController.js` with `.catch((err) => console.error('[db]', err.message))`, and add an `admin_audit_logs` table recording `actor_user_id`, `action`, `target_type`, `target_id`, and `metadata` for user/settings/invoice mutations.

### `[Low] [Architecture, Maintainability & Coupling] Backend: Dead CORS Localhost Fallback, Un-Gated /debug-push, Write-on-GET in Doctor Catalog, and Broken debug_db.js`
- **Location:** `backend/app.js:19-33,90-160`, `backend/appointments/appointmentController.js:409-422`, `backend/debug_db.js:5`
- **Root Cause:** `app.js:29` `if (corsAllowlist.length === 0 && localhostOrigin.test(origin))` is unreachable dead code because `'https://hepziba.vercel.app'` is unconditionally in `corsAllowlist`. `/debug-push` is always mounted in production without an env gate and performs push side-effects on `GET ?trigger=true`. `GET /appointments/catalog/doctors` executes `INSERT INTO doctors ... ON CONFLICT DO NOTHING` on every read request. `backend/debug_db.js:5` writes `WHERE nspname = "public"`, which fails in Postgres (`column "public" does not exist`).
- **Exploit / Failure Scenario:** Unnecessary DB write amplification on doctor catalog reads, unexpected CORS rejection in local setups without `CORS_ORIGIN`, GET-triggered diagnostic notifications, and broken tooling.
- **Remediation:**
```js
// backend/app.js — gate /debug-push behind ENABLE_DEBUG_ENDPOINTS=1 and move trigger to POST
if (process.env.ENABLE_DEBUG_ENDPOINTS === '1') {
  app.get('/debug-push', roleAuth('admin'), debugPushHandler);
  app.get('/debug-push/:appointmentId', roleAuth('admin'), debugPushHandler);
}
// Move 'https://hepziba.vercel.app' into CORS_ORIGIN env var (or evaluate localhostOrigin independently in non-prod).
```
Remove `INSERT INTO doctors` from `listDoctorsForPatients` (doctor rows are already provisioned at `registerDoctor` and `updateUser`), and delete or fix `backend/debug_db.js` (`WHERE nspname = 'public'`).

### `[Low] [Testability & Edge-Case Coverage] Backend: Missing Automated Tests for Google OAuth Flows, Profile Email Mutation, Admin Self-Demotion, and Inventory Edge Cases`
- **Location:** `backend/test/integration/api.integration.test.js:932-949`, `backend/test/redirects.test.js`
- **Root Cause:** Existing tests do not cover `POST /auth/google`, `GET /auth/google/start`, `GET /auth/google/callback`, `PUT /patients/me` email changes, `PUT /patients/:id` `null`/malformed vitals handling, `PUT /admin/users/:id` last-admin demotion, multi-item invoice concurrency, or negative/bounds/integer-overflow and `restock` validation on `POST /inventory` and `PUT /inventory/:id` (currently `api.integration.test.js:932-949` only covers basic `expiry_date` round-trip persistence).
- **Exploit / Failure Scenario:** High-severity security and data-integrity defects in OAuth `state`/`aud` validation and profile `null` coercion reached the codebase undetected.
- **Remediation:**
```js
// backend/test/integration/api.integration.test.js — add regression assertions
await test('google callback rejects missing or forged state before exchanging code', async () => {
  const r = await fetch(`${baseUrl}/auth/google/callback?code=fake`, { redirect: 'manual' });
  eq(r.status, 302);
  assert((r.headers.get('location') || '').includes('error='));
});

await test('admin cannot demote the last active admin via PUT /admin/users/:id', async () => {
  const r = await req('PUT', `/admin/users/${ids['admin@example.test']}`, {
    token: admin.token,
    body: { role: 'patient' },
  });
  eq(r.status, 400);
});
```

### `[Low] [Accessibility (a11y) & Client UX Resilience] Doctor-Admin Web: Static Page Title, Undismissible Billing Line Autocomplete, Off-Screen Error Banner, and Index Keys on Dynamic Rows`
- **Location:** `frontend/doctor-admin-web/index.html:12`, `frontend/doctor-admin-web/src/components/AdminPanel.tsx:221,665-727`, `frontend/doctor-admin-web/src/components/DoctorPanel.tsx:383-384`
- **Root Cause:** `index.html:12` keeps `<title>Hepziba Clinic — Staff Login</title>` static across `/doctor` and `/admin`. In `AdminPanel.tsx:665-727`, `linePick` opens on `onFocus` and does not close on `Escape` or outside click; `AdminPanel.tsx:221` renders action errors only at the top of `.adminMain` (off-screen when scrolled down in Billing/Inventory/Accounts); and `DoctorPanel.tsx:383-384` uses array index `key={i}` on `medicines` rows with mid-list removal.
- **Exploit / Failure Scenario:** Staff scrolled down in Billing miss validation errors rendered at the top of the page, get stuck with open medicine autocomplete overlays, and lose focus/checkbox alignment when deleting an earlier medicine row in `DoctorPanel`.
- **Remediation:**
```tsx
// In AdminPanel.tsx: scroll error banner into view when set:
const errorRef = useRef<HTMLParagraphElement | null>(null);
useEffect(() => {
  if (error) errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}, [error]);
// <p ref={errorRef} className="errorText" role="alert">{error}</p>

// In DoctorPanel.tsx: give blankMedicine() a stable key:
type MedicineRowWithId = MedicineRow & { uid: string };
const blankMedicine = (): MedicineRowWithId => ({
  uid: crypto.randomUUID(),
  name: '', m: false, a: false, e: false, n: false, bf: false, af: true,
});
// medicines.map((m, i) => <div key={m.uid} className="formRow medRow">...)
```

### `[Low] [Business Logic & State Integrity] Doctor-Admin Web: Patient Edit Modal Cannot Clear Optional Fields and Walk-In SpO2 Input Rejects Hypoxic Values Below 50%`
- **Location:** `frontend/doctor-admin-web/src/components/PatientManagement.tsx:229-243,534`
- **Root Cause:** `PatientManagement.tsx:231` defines `blankToUndef = (v: string) => (v.trim() === '' ? undefined : v.trim())` so cleared fields are omitted from the `PUT /patients/:id` payload, while `backend/patients/patientController.js` applies `COALESCE($x, col)`. Separately, `PatientManagement.tsx:534` sets `min="50"` on the walk-in registration SpO2 `<input type="number">`, conflicting with both the JS check (`0–100`, `line 114`) and the Edit modal (`min="0"`, `line 675`).
- **Exploit / Failure Scenario:** Staff cannot clear an erroneously saved Aadhaar, mobile number, BP, or address from the Edit Patient modal, and native HTML5 form validation blocks registering a severely hypoxic pulmonology patient with SpO2 < 50%.
- **Remediation:**
```tsx
// frontend/doctor-admin-web/src/components/PatientManagement.tsx:534
<input
  type="number"
  placeholder="e.g. 98"
  min="0"
  max="100"
  value={formData.spo2}
  onChange={(e) => setFormData({ ...formData, spo2: e.target.value })}
/>
```
And support explicit `null` clearing for optional nullable fields in `editForm` (paired with strict nullable handling on `PUT /patients/:id`).

### `[Low] [Business Logic & State Integrity] Patient Mobile: InvoiceDetailScreen Uses Floating-Point Addition and Displays Misleading Rs 0.00 Medicines Total on Fetch Error`
- **Location:** `frontend/patient-mobile/src/screens/InvoiceDetailScreen.tsx:38,54-77`
- **Root Cause:** Line 38 computes `medTotal` with floating-point addition (`(lines ?? []).reduce((s, l) => s + Number(l.total ?? 0), 0)`) instead of integer paise/cents. Moreover, when `GET /billing/invoices/:id` fails (`linesError === true`), `finally` sets `lines` to `[]` (`line 31`), causing line 71 to display `Medicines total: Rs 0.00` right above `Grand total: Rs <total_amount>`.
- **Exploit / Failure Scenario:** Patients experiencing a transient network error while opening an invoice see `"Medicines total: Rs 0.00"` alongside a non-zero grand total, causing billing confusion at reception.
- **Remediation:**
```tsx
// frontend/patient-mobile/src/screens/InvoiceDetailScreen.tsx
const medTotalCents = (lines ?? []).reduce(
  (sum, l) => sum + Math.round((Number(l.total ?? 0) || 0) * 100),
  0,
);
// ...
<View style={s.line}>
  <Text style={s.lineName}>Medicines total</Text>
  <Text style={s.lineAmt}>
    {linesError ? 'Unavailable' : `Rs ${(medTotalCents / 100).toFixed(2)}`}
  </Text>
</View>
```

### `[Low] [Observability, Logging & Auditability] Patient Mobile: Silent catch Blocks Swallow Push Registration, Session Persistence, and Background Sync Failures`
- **Location:** `frontend/patient-mobile/App.tsx:215-217,252-256,341-343,375-377`, `frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:417-424,515,1086`
- **Root Cause:** Empty `catch {}` / `catch (_) {}` blocks silently drop exceptions during `saveSession` persistence, background notification-triggered refreshes, `AppState` push re-registration, and the notification-warning banner's `Enable` action (`PatientHomeScreen.tsx:1086`).
- **Exploit / Failure Scenario:** Storage quota failures in Web/PWA or push-registration errors on Android/iOS fail silently with no console diagnostics and no error message when the user taps `Enable` in the warning banner.
- **Remediation:**
```ts
// frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:1086 (and console.warn in background handlers)
} catch (err) {
  console.warn('Notification enable failed:', err instanceof Error ? err.message : err);
  setErrorText(err instanceof Error ? err.message : 'Could not enable notifications.');
}
```

### `[Low] [Business Logic & State Integrity] Patient Mobile: Password Reset Trims newPassword While Login/Register Do Not, and Booking Form Retains Stale Values After Submit`
- **Location:** `frontend/patient-mobile/src/screens/AuthScreen.tsx:148,215,232`, `frontend/patient-mobile/src/screens/PatientHomeScreen.tsx:722-728`
- **Root Cause:** `AuthScreen.tsx:215` sends `newPassword: newPassword.trim()` to `/auth/reset-password`, whereas `/auth/register/patient` (`line 148`) and `/auth/login` (`line 232`) send `password` verbatim. Separately, `submitBooking()` (`PatientHomeScreen.tsx:722-728`) navigates to `'home'` after success without clearing `reasonInput`, `symptomsInput`, `priorityInput`, or advancing `appointmentDate`.
- **Exploit / Failure Scenario:** A user resetting their password with accidental leading/trailing whitespace sets a trimmed password that later fails or differs from typed characters; a patient returning to the `Book` tab sees their previous booking details and a potentially past timestamp pre-filled.
- **Remediation:** Send `newPassword` verbatim (matching `login`/`register`) in `AuthScreen.tsx:215` and clear booking inputs after `apiPost('/appointments/', ...)` succeeds in `PatientHomeScreen.tsx`:
```ts
setReasonInput('');
setSymptomsInput('');
setPriorityInput('normal');
```
