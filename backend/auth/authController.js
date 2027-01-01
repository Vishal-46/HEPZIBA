const pool = require('../db');
const jwt = require('jsonwebtoken');
const https = require('https');
const crypto = require('crypto');
const { hashPassword, checkPassword, generateCode, generateSecureToken } = require('../utils/crypto');
const { sendMail } = require('../mailer/mailer');
const { verificationEmail, passwordResetEmail } = require('../mailer/templates');
const { generateUniquePatientCode } = require('../utils/patientCode');
const { isAllowedMobileRedirect } = require('../utils/redirects');
const { normalizeCanonicalEmail } = require('../utils/email');
const { canonicalizePushToken } = require('../utils/push');

const VALID_GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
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

function parseCookies(req) {
  const out = {};
  const header = req.headers?.cookie || '';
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

// True when a 23505 unique violation concerns patients.patient_code.
// Inspects the constraint/detail when the driver provides them; a bare
// 23505 with no identifiable constraint is treated as a code collision by
// callers that insert for a brand-new user (their user_id cannot collide),
// while the existing-user googleLogin path disambiguates with a SELECT.
function isPatientCodeConflict(e) {
  if (!e || e.code !== '23505') return false;
  const hay = `${e.constraint || ''} ${e.detail || ''} ${e.message || ''}`;
  if (/patient_code/i.test(hay)) return true;
  if (/user_id/i.test(hay)) return false;
  return true;
}

const {
  issueSession,
  rotateRefreshToken,
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
  denylistAccessToken,
  requestMeta,
} = require('./sessionTokens');

// Helper to sign short-lived access JWTs — throws when JWT_SECRET is missing
// so callers fail closed (500) instead of issuing unsigned/unverifiable tokens.
// Access tokens carry a jti so POST /auth/logout can denylist them instantly.
function signToken(user) {
  return require('./sessionTokens').signAccessToken(user);
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 10_000 }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Google token verification timed out')));
    req.on('error', reject);
  });
}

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

// --------- PATIENT REGISTRATION (with real email verification) ----------
exports.registerPatient = async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password)
    return res.status(400).json({ error: 'Missing required field.' });

  const normalizedEmail = normalizeCanonicalEmail(email);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id FROM users WHERE email=$1', [normalizedEmail]);
    if (found.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Email already in use.' });
    }

    const hash = await hashPassword(password);
    const code = generateCode();
    const codeHash = hashOtp(normalizedEmail, 'verify', code);
    const inserted = await client.query(`
      INSERT INTO users (name, email, password, role, email_verified, verification_code, verification_code_expires_at, verification_attempts)
      VALUES ($1,$2,$3,'patient',FALSE,$4,NOW() + INTERVAL '15 minutes',0)
      RETURNING id
    `, [name, normalizedEmail, hash, codeHash]);

    const userId = inserted.rows[0].id;
    // Random non-sequential code; pre-checked for uniqueness via the txn client
    // so the check sees uncommitted rows from concurrent txns consistently.
    let patientCode = await generateUniquePatientCode(
      (sql, params) => client.query(sql, params)
    );

    // Plain INSERT: userId is brand-new so no patient row can exist yet.
    // Avoids ON CONFLICT(user_id) which requires UNIQUE(patients.user_id)
    // (added by 002 migration; older DBs without it throw 42P10).
    // Residual race: two concurrent registrations may pass the pre-check with
    // the same code; the loser gets 23505 on patient_code. Regenerate once
    // and retry. (user_id cannot collide here, so 23505 means patient_code.)
    try {
      await client.query(
        `INSERT INTO patients (user_id, patient_code)
         VALUES ($1, $2)`,
        [userId, patientCode]
      );
    } catch (patientInsertErr) {
      if (patientInsertErr && patientInsertErr.code === '23505') {
        patientCode = await generateUniquePatientCode(
          (sql, params) => client.query(sql, params)
        );
        await client.query(
          `INSERT INTO patients (user_id, patient_code)
           VALUES ($1, $2)`,
          [userId, patientCode]
        );
      } else {
        throw patientInsertErr;
      }
    }

    await client.query('COMMIT');

    try {
      const tpl = verificationEmail(code, { patientCode });
      await sendMail({
        to: normalizedEmail,
        from: process.env.FROM_EMAIL,
        subject: tpl.subject,
        text: tpl.text,
        html: tpl.html,
      });
    } catch (mailErr) {
      console.error('registerPatient mailer failure:', mailErr.message);
      // Account exists but email never arrived — client can resend.
      return res.status(201).json({
        message: 'Account created but verification email could not be sent. Please resend the code.',
        patient_code: patientCode,
        requiresVerification: true,
        mailSent: false,
      });
    }

    res.status(201).json({
      message: 'Account created. Verification code sent to your email.',
      patient_code: patientCode,
      requiresVerification: true,
      mailSent: true,
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    if (e && e.code === '23505') {
      // Email conflicts come from the users INSERT above. A patient_code
      // collision surviving the regenerate-and-retry is vanishingly unlikely;
      // surface it as a 500 rather than misreporting "email in use".
      if (isPatientCodeConflict(e)) {
        console.error('registerPatient patient_code collision after retry:', e.detail || e.message);
        return res.status(500).json({ error: 'Registration failed.' });
      }
      return res.status(400).json({ error: 'Email already in use.' });
    }
    console.error(e);
    res.status(500).json({ error: 'Registration failed.' });
  } finally {
    client.release();
  }
};

// --------- ADMIN REGISTRATION (ADMIN ONLY) ----------
exports.registerAdmin = async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Missing required field.' });
  const normalizedEmail = normalizeCanonicalEmail(email);

  try {
    const found = await pool.query('SELECT id FROM users WHERE email=$1', [normalizedEmail]);
    if (found.rows.length) return res.status(400).json({ error: 'Email already in use.' });

    const hash = await hashPassword(password);
    // Admin is immediately verified
    await pool.query(`
      INSERT INTO users (name, email, password, role, email_verified)
      VALUES ($1, $2, $3, 'admin', TRUE)
    `, [name, normalizedEmail, hash]);

    res.json({ message: 'Admin registration successful.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Admin registration failed.' });
  }
};

// --------- DOCTOR REGISTRATION (ADMIN ONLY) ----------
exports.registerDoctor = async (req, res) => {
  const { name, email, password, specialty, phone, bio } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Missing required field.' });
  const normalizedEmail = normalizeCanonicalEmail(email);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query('SELECT id FROM users WHERE email=$1', [normalizedEmail]);
    if (found.rows.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Email already in use.' });
    }

    const hash = await hashPassword(password);
    // Doctor is immediately verified
    const userInsert = await client.query(`
      INSERT INTO users (name, email, password, role, email_verified)
      VALUES ($1, $2, $3, 'doctor', TRUE)
      RETURNING id
    `, [name, normalizedEmail, hash]);

    const userId = userInsert.rows[0].id;
    const doctorExists = (await client.query('SELECT 1 FROM doctors WHERE user_id=$1', [userId])).rowCount > 0;
    if (doctorExists) {
      await client.query(
        `UPDATE doctors
         SET specialty=COALESCE($1,specialty), phone=COALESCE($2,phone), bio=COALESCE($3,bio)
         WHERE user_id=$4`,
        [specialty || null, phone || null, bio || null, userId]
      );
    } else {
      await client.query(
        `INSERT INTO doctors (user_id, specialty, phone, bio)
         VALUES ($1, $2, $3, $4)`,
        [userId, specialty || null, phone || null, bio || null]
      );
    }

    await client.query('COMMIT');

    res.json({ message: 'Doctor registration successful.' });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
    if (e && e.code === '23505') {
      return res.status(400).json({ error: 'Email already in use.' });
    }
    console.error(e);
    res.status(500).json({ error: 'Doctor registration failed.' });
  } finally {
    client.release();
  }
};

// --------- VERIFY EMAIL (real) ----------
exports.verifyEmail = async (req, res) => {
  const { email, code } = req.body;
  if (!email || !code) return res.status(400).json({ error: 'Missing field.' });
  const normalizedEmail = normalizeCanonicalEmail(email);
  const trimmedCode = String(code).trim();
  try {
    const q = await pool.query(
      `UPDATE users
          SET verification_attempts = COALESCE(verification_attempts, 0) + 1
        WHERE email = $1
        RETURNING id, verification_code, email_verified, verification_attempts,
                  (verification_code_expires_at IS NOT NULL AND verification_code_expires_at > NOW()) AS code_valid`,
      [normalizedEmail]
    );
    if (!q.rows.length) return res.status(400).json({ error: 'Invalid code.' });
    const user = q.rows[0];
    if (user.email_verified) return res.json({ message: 'Email already verified. Please log in.' });
    // Expiry is evaluated by Postgres. `verification_code_expires_at` is a
    // TIMESTAMP (no time zone); parsing it in Node would silently shift the
    // value by the process timezone offset and reject fresh codes.
    const expectedHash = hashOtp(normalizedEmail, 'verify', trimmedCode);
    const attempts = Number(user.verification_attempts || 0);
    if (
      attempts > MAX_OTP_ATTEMPTS ||
      !user.verification_code ||
      !user.code_valid ||
      !timingSafeHexEqual(user.verification_code, expectedHash)
    ) {
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await pool.query(
          `UPDATE users SET verification_code=NULL, verification_code_expires_at=NULL, verification_attempts=0 WHERE id=$1`,
          [user.id]
        );
      }
      return res.status(400).json({ error: 'Invalid or expired code.' });
    }
    await pool.query(
      `UPDATE users SET email_verified=TRUE, verification_code=NULL, verification_code_expires_at=NULL, verification_attempts=0 WHERE id=$1`,
      [user.id]
    );
    res.json({ message: 'Email verified. Please log in.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Verification failed.' });
  }
};

// --------- RESEND VERIFICATION CODE ----------
exports.resendVerification = async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Missing field.' });
  const normalizedEmail = normalizeCanonicalEmail(email);
  try {
    const q = await pool.query(`SELECT id, email_verified FROM users WHERE email=$1`, [normalizedEmail]);
    if (!q.rows.length) return res.status(400).json({ error: 'Account not found. Please register.' });
    const user = q.rows[0];
    if (user.email_verified) return res.json({ message: 'Email already verified. Please log in.' });
    const code = generateCode();
    const codeHash = hashOtp(normalizedEmail, 'verify', code);
    await pool.query(
      `UPDATE users SET verification_code=$1, verification_code_expires_at=NOW() + INTERVAL '15 minutes', verification_attempts=0 WHERE id=$2`,
      [codeHash, user.id]
    );
    try {
      const tpl = verificationEmail(code);
      await sendMail({
        to: normalizedEmail,
        from: process.env.FROM_EMAIL,
        subject: tpl.subject,
        text: tpl.text,
        html: tpl.html,
      });
    } catch (mailErr) {
      console.error('resendVerification mailer failure:', mailErr.message);
      if (process.env.NODE_ENV === 'production') {
        return res.status(500).json({ error: 'Could not send verification email, please try again.' });
      }
    }
    res.json({ message: 'Verification code resent to your email.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Resend failed.' });
  }
};

// --------- LOGIN ----------
exports.login = async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Missing field.' });

  const normalizedEmail = normalizeCanonicalEmail(email);

  try {
    const q = await pool.query(`SELECT * FROM users WHERE email=$1`, [normalizedEmail]);
    if (q.rows.length === 0) return res.status(401).json({ error: 'Invalid credentials.' });
    const user = q.rows[0];
    if (!user.active) return res.status(401).json({ error: 'Account deactivated.' });
    if (!user.email_verified) {
      return res.status(403).json({ error: 'Email not verified. Please verify your email.', code: 'EMAIL_NOT_VERIFIED' });
    }
    if (!user.password) return res.status(401).json({ error: 'Invalid credentials.' });
    const ok = await checkPassword(password, user.password);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials.' });

    const session = await issueSession(user, requestMeta(req));
    res.json(session);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Login failed.' });
  }
};

// --------- INITIATE PASSWORD RESET ----------
exports.forgotPassword = async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Missing field.' });
  const normalizedEmail = normalizeCanonicalEmail(email);

  try {
    // Generic response either way to avoid account-enumeration.
    const genericMsg = { message: 'If the account exists, you will receive instructions.' };
    const q = await pool.query('SELECT id FROM users WHERE email=$1', [normalizedEmail]);
    if (!q.rows.length) return res.json(genericMsg);
    const user = q.rows[0];

    // M1: no email_verified gate — any existing account may reset.
    // Persist the code BEFORE sending mail so a crash between the two
    // cannot leave an emailed-but-unknown code.
    const code = generateCode();
    const codeHash = hashOtp(normalizedEmail, 'reset', code);
    await pool.query(
      `UPDATE users SET reset_code=$1, reset_code_expires_at=NOW() + INTERVAL '15 minutes', reset_attempts=0 WHERE id=$2`,
      [codeHash, user.id]
    );
    try {
      const tpl = passwordResetEmail(code);
      await sendMail({
        to: normalizedEmail,
        from: process.env.FROM_EMAIL,
        subject: tpl.subject,
        text: tpl.text,
        html: tpl.html,
      });
    } catch (mailErr) {
      console.error('forgotPassword mailer failure:', mailErr.message);
      if (process.env.NODE_ENV === 'production') {
        // Prod: do not leave a code the user never received.
        await pool.query(
          `UPDATE users SET reset_code=NULL, reset_code_expires_at=NULL, reset_attempts=0 WHERE id=$1`,
          [user.id]
        );
        return res.status(500).json({ error: 'Could not send reset email, please try again.' });
      }
    }
    res.json(genericMsg);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Reset initiation failed.' });
  }
};

// --------- RESET PASSWORD ----------
exports.resetPassword = async (req, res) => {
  const { email, code, newPassword } = req.body;
  if (!email || !code || !newPassword) return res.status(400).json({ error: 'Missing field.' });
  if (String(newPassword).length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  const normalizedEmail = normalizeCanonicalEmail(email);

  try {
    // M1: no email_verified gate — reset works for any existing account.
    const q = await pool.query(
      `UPDATE users
          SET reset_attempts = COALESCE(reset_attempts, 0) + 1
        WHERE email = $1
        RETURNING id, reset_code, reset_attempts,
                  (reset_code_expires_at IS NOT NULL AND reset_code_expires_at > NOW()) AS code_valid`,
      [normalizedEmail]
    );
    if (!q.rows.length) return res.status(400).json({ error: 'Invalid code.' });
    const user = q.rows[0];
    // Evaluate expiry in Postgres: reset_code_expires_at is TIMESTAMP without
    // time zone, so JS Date parsing depends on the Node process timezone.
    const expectedHash = hashOtp(normalizedEmail, 'reset', String(code).trim());
    const attempts = Number(user.reset_attempts || 0);
    if (
      attempts > MAX_OTP_ATTEMPTS ||
      !user.reset_code ||
      !user.code_valid ||
      !timingSafeHexEqual(user.reset_code, expectedHash)
    ) {
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await pool.query(
          `UPDATE users SET reset_code=NULL, reset_code_expires_at=NULL, reset_attempts=0 WHERE id=$1`,
          [user.id]
        );
      }
      return res.status(400).json({ error: 'Invalid or expired code.' });
    }
    const hashed = await hashPassword(newPassword);
    // A password reset must invalidate every existing session. Refresh tokens
    // are revoked immediately; access tokens are rejected by roleAuth once
    // password_changed_at is newer than the token's iat.
    // Password + invalidation marker change together so a reset can never
    // leave old sessions valid because the second UPDATE failed.
    try {
      await pool.query(
        `UPDATE users
         SET password=$1, reset_code=NULL, reset_code_expires_at=NULL, reset_attempts=0, password_changed_at=NOW()
         WHERE id=$2`,
        [hashed, user.id]
      );
    } catch (e) {
      if (!e || e.code !== '42703') throw e;
      // Older DB without password_changed_at: refresh revocation still applies.
      await pool.query(
        `UPDATE users SET password=$1, reset_code=NULL, reset_code_expires_at=NULL, reset_attempts=0 WHERE id=$2`,
        [hashed, user.id]
      );
    }
    await revokeAllUserRefreshTokens(user.id);
    res.json({ message: 'Password reset successful, you may now log in.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Reset failed.' });
  }
};

// --------- GOOGLE LOGIN (shared user find/create) ----------
// Takes a verified Google tokeninfo payload, finds or creates the patient,
// and returns the user row { id, name, email, role }. Callers issue a session
// (access + refresh) via issueSession(). Throws with .status for HTTP mapping.
async function findOrCreatePatientFromGooglePayload(googlePayload) {
  const normalizedEmail = normalizeCanonicalEmail(googlePayload.email || '');
  if (!normalizedEmail) {
    const err = new Error('Email not found in Google token.');
    err.status = 400;
    throw err;
  }

  const existing = await pool.query('SELECT * FROM users WHERE email=$1', [normalizedEmail]);

  if (existing.rows.length) {
    const user = existing.rows[0];
    if (!user.active) {
      const err = new Error('Account deactivated.');
      err.status = 401;
      throw err;
    }
    if (user.role !== 'patient') {
      const err = new Error('Account role not allowed.');
      err.status = 403;
      throw err;
    }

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
                verification_attempts = 0,
                reset_code = NULL,
                reset_code_expires_at = NULL,
                reset_attempts = 0
          WHERE id = $3`,
        [rotatedHash, googleName, user.id]
      );
      await revokeAllUserRefreshTokens(user.id);
    }

    const patientExists = (await pool.query('SELECT 1 FROM patients WHERE user_id=$1', [user.id])).rowCount > 0;
    if (!patientExists) {
      const queryViaPool = (sql, params) => pool.query(sql, params);
      const patientCode = await generateUniquePatientCode(queryViaPool);
      try {
        await pool.query(
          `INSERT INTO patients (user_id, patient_code)
           VALUES ($1, $2)`,
          [user.id, patientCode]
        );
      } catch (patientInsertErr) {
        if (!patientInsertErr || patientInsertErr.code !== '23505') throw patientInsertErr;
        // Residual race — re-check before retrying:
        // - user_id conflict (concurrent login created the row first):
        //   the record now exists, so continue login without retrying.
        // - patient_code conflict: regenerate once and retry the insert.
        const nowExists =
          (await pool.query('SELECT 1 FROM patients WHERE user_id=$1', [user.id])).rowCount > 0;
        if (nowExists) {
          // Concurrent creation won — nothing more to do.
        } else if (isPatientCodeConflict(patientInsertErr)) {
          const retryCode = await generateUniquePatientCode(queryViaPool);
          await pool.query(
            `INSERT INTO patients (user_id, patient_code)
             VALUES ($1, $2)`,
            [user.id, retryCode]
          );
        } else {
          throw patientInsertErr;
        }
      }
    }

    const tokenUser = { id: user.id, name: user.name, email: user.email, role: user.role };
    return tokenUser;
  }

  const name = String(googlePayload.name || googlePayload.given_name || 'Patient').trim();
  // Throwaway secret — never emailed or shown; only to satisfy NOT NULL.
  const tempPassword = generateSecureToken(24);
  const hash = await hashPassword(tempPassword);

  const inserted = await pool.query(
    `INSERT INTO users (name, email, password, role, email_verified)
     VALUES ($1, $2, $3, 'patient', TRUE)
     RETURNING id, name, email, role`,
    [name, normalizedEmail, hash]
  );

  const user = inserted.rows[0];
  // Random non-sequential code, pre-checked for uniqueness via pool.
  const queryViaPool = (sql, params) => pool.query(sql, params);
  let patientCode = await generateUniquePatientCode(queryViaPool);
  // Residual race: same-code concurrent insert yields 23505 on
  // patient_code (user_id is brand-new, so it cannot collide here).
  // Regenerate once and retry.
  try {
    await pool.query(
      `INSERT INTO patients (user_id, patient_code)
       VALUES ($1, $2)`,
      [user.id, patientCode]
    );
  } catch (patientInsertErr) {
    if (patientInsertErr && patientInsertErr.code === '23505') {
      patientCode = await generateUniquePatientCode(queryViaPool);
      await pool.query(
        `INSERT INTO patients (user_id, patient_code)
         VALUES ($1, $2)`,
        [user.id, patientCode]
      );
    } else {
      throw patientInsertErr;
    }
  }

  const tokenUser = { id: user.id, name: user.name, email: user.email, role: user.role };
  return tokenUser;
}

// --------- GOOGLE LOGIN (legacy direct idToken POST; kept for compat) ----------
exports.googleLogin = async (req, res) => {
  const { idToken } = req.body;
  if (!idToken) return res.status(400).json({ error: 'Missing id token.' });

  try {
    const googlePayload = await verifyGoogleIdToken(idToken);
    const tokenUser = await findOrCreatePatientFromGooglePayload(googlePayload);
    const session = await issueSession(tokenUser, requestMeta(req));
    return res.json(session);
  } catch (e) {
    console.error(e);
    const status = e && e.status ? e.status : 401;
    return res.status(status).json({ error: e instanceof Error ? e.message : 'Google login failed.' });
  }
};

// --------- GOOGLE OAUTH VIA BACKEND (no Expo proxy) ----------
// Google only ever sees the backend redirect URI, so the mobile app never
// needs frontend client IDs or an expo-auth-session redirect like
// exp://192.168.x.x:8081 (which Google blocks with 400 invalid_request).
function getGoogleOAuthConfig() {
  return {
    clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    redirectUri: (process.env.GOOGLE_REDIRECT_URI || '').trim(),
    defaultReturnTo: (process.env.MOBILE_GOOGLE_REDIRECT || 'patient-mobile://auth').trim(),
  };
}

// Only allow returning the JWT to our own app schemes — prevents open-redirect.
// See utils/redirects.js: Expo Go/LAN redirects are development-only.

// Stateless OAuth state (Vercel-safe): no in-memory Map, since serverless
// invocations may hit different lambdas. state = base64url(payload).sig where
// payload = { r: returnTo, n: nonce, iat } and sig = HMAC-SHA256(JWT_SECRET).
// 10-min TTL, single-use is best-effort (no server store on serverless).
function b64urlEncode(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}
function b64urlDecode(str) {
  return JSON.parse(Buffer.from(String(str), 'base64url').toString('utf8'));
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

async function exchangeCodeForTokens({ code, clientId, clientSecret, redirectUri }) {
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error((data && (data.error_description || data.error)) || 'Google code exchange failed');
  }
  if (!data || !data.id_token) throw new Error('Google did not return an ID token');
  return data;
}

function oauthReturnSeparator(returnTo) {
  if (/^https?:\/\//i.test(returnTo)) return '#';
  return returnTo.includes('?') ? '&' : '?';
}

function redirectWithError(res, returnTo, message, clientNonce = '') {
  const sep = oauthReturnSeparator(returnTo);
  const params = new URLSearchParams({ error: message });
  if (clientNonce) params.set('client_nonce', clientNonce);
  return res.redirect(`${returnTo}${sep}${params.toString()}`);
}

// GET /auth/google/start?redirect=<mobile-deep-link>
// e.g. redirect=patient-mobile://auth  (prod) or exp://192.168.x.x:8081/--/auth (Expo Go dev)
exports.startGoogleOAuth = async (req, res) => {
  const { clientId, clientSecret, redirectUri, defaultReturnTo } = getGoogleOAuthConfig();
  const requested = typeof req.query.redirect === 'string' ? req.query.redirect : '';
  const returnTo = isAllowedMobileRedirect(requested) ? requested : defaultReturnTo;
  const clientNonce =
    typeof req.query.client_nonce === 'string' ? req.query.client_nonce.trim().slice(0, 128) : '';

  if (!clientId || !clientSecret || !redirectUri) {
    return res.status(500).json({
      error: 'Google OAuth is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI on the backend.',
    });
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

// GET /auth/google/callback?code=...&state=...
exports.googleOAuthCallback = async (req, res) => {
  const { clientId, clientSecret, redirectUri } = getGoogleOAuthConfig();
  const { code, state, error } = req.query;
  const bindNonce = parseCookies(req).oauth_state_bind || '';
  res.clearCookie('oauth_state_bind', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/auth/google',
  });

  const stateData = typeof state === 'string' ? consumeOAuthState(state, bindNonce) : null;
  if (!stateData) {
    return res.status(400).json({ error: 'Invalid or expired OAuth state.' });
  }
  const { returnTo, clientNonce } = stateData;

  if (error) return redirectWithError(res, returnTo, String(error), clientNonce);
  if (!code || typeof code !== 'string') return redirectWithError(res, returnTo, 'Google login was cancelled.', clientNonce);
  if (!clientId || !clientSecret || !redirectUri) {
    return res.status(500).json({ error: 'Google OAuth is not configured on the backend.' });
  }

  try {
    const tokens = await exchangeCodeForTokens({ code, clientId, clientSecret, redirectUri });
    const googlePayload = await verifyGoogleIdToken(tokens.id_token);
    const tokenUser = await findOrCreatePatientFromGooglePayload(googlePayload);
    const session = await issueSession(tokenUser, requestMeta(req));

    const params = new URLSearchParams({
      token: session.token,
      id: String(session.user.id),
      name: session.user.name,
      email: session.user.email,
      role: session.user.role,
      refresh: session.refreshToken,
      ...(clientNonce ? { client_nonce: clientNonce } : {}),
    });
    const sep = oauthReturnSeparator(returnTo);
    return res.redirect(`${returnTo}${sep}${params.toString()}`);
  } catch (e) {
    console.error('googleOAuthCallback:', e && e.message);
    return redirectWithError(res, returnTo, (e instanceof Error ? e.message : 'Google login failed.'), clientNonce);
  }
};

// --------- SESSION REFRESH / LOGOUT ----------
// POST /auth/refresh { refreshToken } -> rotates the family, returns a new pair.
// Reuse of an already-rotated token kills the whole family (theft protection).
exports.refresh = async (req, res) => {
  const { refreshToken } = req.body || {};
  if (!refreshToken || typeof refreshToken !== 'string') {
    return res.status(400).json({ error: 'Missing refresh token.' });
  }
  try {
    const session = await rotateRefreshToken(refreshToken, requestMeta(req));
    return res.json(session);
  } catch (e) {
    const status = e && e.status ? e.status : 401;
    return res.status(status).json({ error: e instanceof Error ? e.message : 'Refresh failed.' });
  }
};

function bearerFrom(req) {
  const header = req.headers.authorization || '';
  const parts = header.split(' ');
  if (parts.length === 2 && /^Bearer$/i.test(parts[0]) && parts[1]) return parts[1];
  return null;
}

// POST /auth/logout { refreshToken?, pushToken? } -> revokes the refresh token (if given)
// AND denylists the current access JWT (if a Bearer is present), so logout
// takes effect immediately instead of at access expiry. Also deactivates the
// caller's push token when provided so a device whose access token expired
// before logout still stops receiving notifications for the signed-out user.
exports.logout = async (req, res) => {
  try {
    const { refreshToken, pushToken } = req.body || {};
    let actorUserId = null;
    if (refreshToken && typeof refreshToken === 'string') {
      const { sha256Hex } = require('./sessionTokens');
      const rt = await pool.query(
        'SELECT user_id FROM refresh_tokens WHERE token_hash = $1',
        [sha256Hex(refreshToken)],
      );
      if (rt.rows[0]?.user_id) actorUserId = Number(rt.rows[0].user_id);
      await revokeRefreshToken(refreshToken);
    }
    const access = bearerFrom(req);
    if (access) {
      if (!actorUserId && process.env.JWT_SECRET) {
        try {
          const verified = jwt.verify(access, process.env.JWT_SECRET, { ignoreExpiration: true });
          if (verified && verified.id) actorUserId = Number(verified.id);
        } catch {
          // ignore malformed token
        }
      }
      await denylistAccessToken(access);
    }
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
  } catch (e) {
    console.error('logout:', e && e.message);
  }
  return res.json({ message: 'Logged out.' });
};

// POST /auth/logout-all (auth required) -> kills every session on all devices.
exports.logoutAll = async (req, res) => {
  try {
    if (req.user && req.user.id) await revokeAllUserRefreshTokens(req.user.id);
    const access = bearerFrom(req);
    if (access) await denylistAccessToken(access);
  } catch (e) {
    console.error('logoutAll:', e && e.message);
  }
  return res.json({ message: 'Logged out everywhere.' });
};

// --------- VERIFIED EMAIL CHANGE (2-STEP) ----------
exports.requestEmailChange = async (req, res) => {
  const { currentPassword, newEmail } = req.body || {};
  if (!currentPassword || !newEmail) {
    return res.status(400).json({ error: 'Current password and new email are required.' });
  }
  const normalizedNewEmail = normalizeCanonicalEmail(newEmail);
  if (!normalizedNewEmail) {
    return res.status(400).json({ error: 'Invalid email address.' });
  }
  try {
    const uq = await pool.query('SELECT id, email, password FROM users WHERE id = $1', [req.user.id]);
    if (!uq.rows.length) return res.status(404).json({ error: 'User not found.' });
    const user = uq.rows[0];
    if (!user.password) {
      return res.status(400).json({ error: 'Password login is not configured for this account.' });
    }
    const ok = await checkPassword(currentPassword, user.password);
    if (!ok) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }
    if (normalizedNewEmail === normalizeCanonicalEmail(user.email)) {
      return res.status(400).json({ error: 'New email must be different from your current email.' });
    }
    const dup = await pool.query('SELECT id FROM users WHERE email = $1 AND id <> $2', [normalizedNewEmail, user.id]);
    if (dup.rows.length) {
      return res.status(400).json({ error: 'Email already in use.' });
    }

    const code = generateCode();
    const codeHash = hashOtp(normalizedNewEmail, 'email-change', code);
    await pool.query(
      `UPDATE users
          SET pending_email = $1,
              pending_email_code = $2,
              pending_email_expires_at = NOW() + INTERVAL '15 minutes',
              pending_email_attempts = 0
        WHERE id = $3`,
      [normalizedNewEmail, codeHash, user.id]
    );
    try {
      const tpl = verificationEmail(code);
      await sendMail({
        to: normalizedNewEmail,
        from: process.env.FROM_EMAIL,
        subject: 'Confirm your new email address',
        text: tpl.text,
        html: tpl.html,
      });
    } catch (mailErr) {
      console.error('requestEmailChange mailer failure:', mailErr.message);
      if (process.env.NODE_ENV === 'production') {
        await pool.query(
          `UPDATE users SET pending_email=NULL, pending_email_code=NULL, pending_email_expires_at=NULL, pending_email_attempts=0 WHERE id=$1`,
          [user.id]
        );
        return res.status(500).json({ error: 'Could not send verification email, please try again.' });
      }
    }
    return res.json({ message: 'Verification code sent to your new email address.' });
  } catch (e) {
    console.error('requestEmailChange error:', e);
    return res.status(500).json({ error: 'Could not request email change.' });
  }
};

exports.confirmEmailChange = async (req, res) => {
  const { code } = req.body || {};
  if (!code) return res.status(400).json({ error: 'Verification code is required.' });
  const trimmedCode = String(code).trim();
  try {
    const q = await pool.query(
      `UPDATE users
          SET pending_email_attempts = COALESCE(pending_email_attempts, 0) + 1
        WHERE id = $1
        RETURNING id, pending_email, pending_email_code, pending_email_attempts,
                  (pending_email_expires_at IS NOT NULL AND pending_email_expires_at > NOW()) AS code_valid`,
      [req.user.id]
    );
    if (!q.rows.length) return res.status(404).json({ error: 'User not found.' });
    const row = q.rows[0];
    const pendingEmail = normalizeCanonicalEmail(row.pending_email || '');
    const attempts = Number(row.pending_email_attempts || 0);
    const expectedHash = pendingEmail ? hashOtp(pendingEmail, 'email-change', trimmedCode) : '';
    if (
      !pendingEmail ||
      attempts > MAX_OTP_ATTEMPTS ||
      !row.pending_email_code ||
      !row.code_valid ||
      !timingSafeHexEqual(row.pending_email_code, expectedHash)
    ) {
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await pool.query(
          `UPDATE users SET pending_email=NULL, pending_email_code=NULL, pending_email_expires_at=NULL, pending_email_attempts=0 WHERE id=$1`,
          [req.user.id]
        );
      }
      return res.status(400).json({ error: 'Invalid or expired code.' });
    }

    const dup = await pool.query('SELECT id FROM users WHERE email = $1 AND id <> $2', [pendingEmail, req.user.id]);
    if (dup.rows.length) {
      return res.status(400).json({ error: 'Email already in use.' });
    }

    await pool.query(
      `UPDATE users
          SET email = $1,
              email_verified = TRUE,
              pending_email = NULL,
              pending_email_code = NULL,
              pending_email_expires_at = NULL,
              pending_email_attempts = 0,
              password_changed_at = NOW()
        WHERE id = $2`,
      [pendingEmail, req.user.id]
    );
    await revokeAllUserRefreshTokens(req.user.id);
    const access = bearerFrom(req);
    if (access) await denylistAccessToken(access);
    return res.json({ message: 'Email updated. Please log in again.', email: pendingEmail });
  } catch (e) {
    if (e && e.code === '23505') {
      return res.status(400).json({ error: 'Email already in use.' });
    }
    console.error('confirmEmailChange error:', e);
    return res.status(500).json({ error: 'Could not confirm email change.' });
  }
};
