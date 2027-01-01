'use strict';

function parsePgIntId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 2147483647 ? n : null;
}

module.exports = { parsePgIntId };
