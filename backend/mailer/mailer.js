const nodemailer = require('nodemailer');

const RESEND_API_URL = 'https://api.resend.com/emails';
const RESEND_TIMEOUT_MS = 15000;

// Sender resolution for the Resend path: RESEND_FROM wins so the 4-step
// setup works out of the box (FROM_EMAIL is typically an unverified
// placeholder like no-reply@example.com which Resend would reject).
// NOTE: onboarding@resend.dev only delivers to the address used to sign
// up for Resend. For production, verify your own domain in Resend and set
// RESEND_FROM (e.g. "Hepziba <no-reply@yourdomain.com>").
function resolveResendFrom(explicitFrom) {
  return (
    process.env.RESEND_FROM ||
    explicitFrom ||
    process.env.FROM_EMAIL ||
    'onboarding@resend.dev'
  );
}

// ---- Tier 1: Resend HTTPS API (works where outbound SMTP is blocked) ----
async function sendViaResend({ to, from, subject, text, html }) {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);
  try {
    const res = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: resolveResendFrom(from),
        to,
        subject,
        html: html || undefined,
        text: text || undefined,
      }),
      signal: controller.signal,
    });

    const bodyText = await res.text().catch(() => '');
    if (!res.ok) {
      throw new Error(`Resend API error ${res.status}: ${bodyText.slice(0, 300)}`);
    }
    let data = null;
    try {
      data = bodyText ? JSON.parse(bodyText) : null;
    } catch (_) {
      data = { raw: bodyText };
    }
    console.log(`Email sent via Resend to ${Array.isArray(to) ? to.join(',') : to}${data && data.id ? ` (id ${data.id})` : ''}`);
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error(`Resend API timed out after ${RESEND_TIMEOUT_MS}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Tier 2: existing nodemailer SMTP path (kept as-is) ----
let smtpTransporter = null;
function getSmtpTransporter() {
  if (!smtpTransporter) {
    smtpTransporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
  }
  return smtpTransporter;
}

// ---- Tier 3: Ethereal dev fallback (port 465 SSL) ----
let etherealTransporterPromise = null;
function getEtherealTransporter() {
  if (!etherealTransporterPromise) {
    etherealTransporterPromise = (async () => {
      const testAccount = await nodemailer.createTestAccount();
      // Port 465 (implicit SSL) is less commonly filtered than 587 (STARTTLS).
      return nodemailer.createTransport({
        host: testAccount.smtp.host,
        port: 465,
        secure: true,
        auth: { user: testAccount.user, pass: testAccount.pass },
        disableFileAccess: true,
        disableUrlAccess: true,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
      });
    })();
  }
  return etherealTransporterPromise;
}

function logDevPreviewUrl(info) {
  if (process.env.NODE_ENV === 'development' && process.env.DEBUG_MAIL === '1' && nodemailer.getTestMessageUrl) {
    console.log('Ethereal preview URL:', nodemailer.getTestMessageUrl(info));
  }
}

module.exports = {
  /**
   * Same signature as before so controllers are untouched:
   * sendMail({ to, from, subject, text, html }).
   *
   * Priority:
   *  1. RESEND_API_KEY set -> Resend HTTPS API (port-443 friendly).
   *  2. SMTP_USER/SMTP_PASS set -> nodemailer SMTP.
   *  3. Ethereal dev fallback (+ dev console.log of the OTP code).
   */
  sendMail: async (options) => {
    const { to, from, subject, text, html } = options || {};

    // Tier 1: Resend HTTPS.
    if ((process.env.RESEND_API_KEY || '').trim()) {
      return sendViaResend({ to, from, subject, text, html });
    }

    const defaultFrom = process.env.FROM_EMAIL;

    // Tier 2: configured SMTP.
    if (process.env.SMTP_USER && process.env.SMTP_PASS) {
      const transporter = getSmtpTransporter();
      const info = await transporter.sendMail({
        to,
        from: from || defaultFrom,
        subject,
        text,
        html,
      });
      return info;
    }

    // Tier 3: Ethereal dev fallback.
    const transporter = await getEtherealTransporter();
    try {
      const info = await transporter.sendMail({
        to,
        from: from || defaultFrom,
        subject,
        text,
        html,
      });
      logDevPreviewUrl(info);
      return info;
    } catch (err) {
      if (process.env.NODE_ENV === 'development') {
        console.warn(`[dev] Ethereal send failed (${err && err.message}) for ${to} subject "${subject}"`);
      }
      throw err;
    }
  },
};
