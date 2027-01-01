'use strict';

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
