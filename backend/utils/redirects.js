// Allow-list for the mobile deep link that receives the OAuth session.
// Only our own scheme (plus explicit operator allow-list entries) is accepted
// in production. Expo Go / LAN HTTP redirects are development-only: leaving
// them enabled in production lets an attacker redirect a freshly issued JWT
// (and refresh token) to a host they control.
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
  const rawAllowlist = options.allowlist ?? [
    process.env.MOBILE_REDIRECT_ALLOWLIST || '',
    process.env.PWA_URL || '',
    process.env.FRONTEND_URL || '',
  ].filter(Boolean).join(',');
  const allowlist = String(rawAllowlist)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (allowlist.some((prefix) => {
    try {
      const allowed = new URL(prefix);
      const target = new URL(value);
      if (allowed.protocol === 'http:' || allowed.protocol === 'https:') {
        return target.origin === allowed.origin && pathStartsWithSegment(target.pathname, allowed.pathname);
      }
      return value === prefix || value.startsWith(`${prefix}/`);
    } catch {
      return value === prefix || value.startsWith(`${prefix}/`);
    }
  })) return true;
  if (value.startsWith('patient-mobile://')) return true;

  // Fail closed unless explicitly running in development or test.
  if (nodeEnv !== 'development' && nodeEnv !== 'test') return false;

  return (
    value.startsWith('exp://') ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(value) ||
    /^http:\/\/(192\.168\.|10\.)/.test(value)
  );
}

module.exports = { isAllowedMobileRedirect };
