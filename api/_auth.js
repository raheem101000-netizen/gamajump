// api/_auth.js — shared secret check for protected endpoints.
// (The leading underscore keeps Vercel from turning this file into a function.)
//
// Secrets are only accepted in the header Authorization: Bearer <secret>, never in the URL
// (a URL ends up in browser history and logs).
const crypto = require('crypto');

// Constant-time comparison; hashing first gives both sides the same length.
function secretMatches(given, expected) {
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

// True when the request's bearer token matches one of the given secrets.
function hasBearerSecret(req, ...secrets) {
  const header = (req.headers && req.headers.authorization) || '';
  if (!header.startsWith('Bearer ')) return false;
  const given = header.slice('Bearer '.length);
  return secrets.some((secret) => secretMatches(given, secret));
}

module.exports = { secretMatches, hasBearerSecret };
