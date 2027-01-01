const express = require('express');
const router = express.Router();
const ctrl = require('./authController');

const { body } = require('express-validator');
const validate = require('../middleware/validate');
const { loginLimiter, forgotLimiter, resetLimiter, verifyLimiter } = require('../middleware/rateLimit');
const { normalizeCanonicalEmail } = require('../utils/email');

// Registration (public, patient-only; rate-limited to prevent mail bombing)
router.post('/register/patient', forgotLimiter, [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
  body('password').isLength({ min: 8 }),
  body('name').notEmpty().trim()
], validate, ctrl.registerPatient);

// Email verification (real): code issued at registration, 15-min expiry.
router.post('/verify-email', verifyLimiter, [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
  body('code').matches(/^\d{6}$/),
], validate, ctrl.verifyEmail);
router.post('/resend-verification', forgotLimiter, [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
], validate, ctrl.resendVerification);

// Login (rate-limited: brute-force protection)
router.post('/login', loginLimiter, [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
  body('password').notEmpty()
], validate, ctrl.login);

// Google OAuth login (rate-limited like password login)
router.post('/google', loginLimiter, [
  body('idToken').notEmpty().isString().trim()
], validate, ctrl.googleLogin);

// Session refresh + logout (refresh is rate-limited like login: token-guessing protection)
router.post('/refresh', loginLimiter, [
  body('refreshToken').notEmpty().isString().trim()
], validate, ctrl.refresh);
router.post('/logout', ctrl.logout);

// Google OAuth via backend (no Expo proxy / no frontend client IDs).
// App opens GET /auth/google/start in a browser; Google redirects to the
// backend callback, which finally redirects to the mobile deep link.
router.get('/google/start', ctrl.startGoogleOAuth);
router.get('/google/callback', ctrl.googleOAuthCallback);

// Password reset (rate-limited: email-abuse + code-guessing protection)
router.post('/forgot-password', forgotLimiter, [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail)
], validate, ctrl.forgotPassword);
router.post('/reset-password', resetLimiter, [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
  body('code').matches(/^\d{6}$/),
  body('newPassword').isLength({ min: 8 })
], validate, ctrl.resetPassword);

const roleAuth = require('../middleware/roleAuth');

// Kill every session on all devices (requires any valid access token).
router.post('/logout-all', roleAuth(['patient', 'doctor', 'admin']), ctrl.logoutAll);

// Verified 2-step email change
router.post('/request-email-change', roleAuth(['patient', 'doctor', 'admin']), forgotLimiter, [
  body('currentPassword').notEmpty().isString(),
  body('newEmail').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
], validate, ctrl.requestEmailChange);
router.post('/confirm-email-change', roleAuth(['patient', 'doctor', 'admin']), verifyLimiter, [
  body('code').matches(/^\d{6}$/),
], validate, ctrl.confirmEmailChange);

// Admin-only registration endpoints — NEVER public. There is no public
// signup for doctor/admin roles. The very first admin cannot be created via
// this API (chicken-and-egg: no admin token exists yet); seed it directly
// in the database — see sql/003_seed_admin_example.sql (placeholders only,
// no real secrets).
router.post('/register/doctor', roleAuth('admin'), [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
  body('password').isLength({ min: 8 }),
  body('name').notEmpty().trim(),
  body('specialty').optional().isString().trim(),
  body('phone').optional().isString().trim(),
  body('bio').optional().isString().trim()
], validate, ctrl.registerDoctor);
router.post('/register/admin', roleAuth('admin'), [
  body('email').trim().isEmail().customSanitizer(normalizeCanonicalEmail),
  body('password').isLength({ min: 8 }),
  body('name').notEmpty().trim()
], validate, ctrl.registerAdmin);

module.exports = router;
