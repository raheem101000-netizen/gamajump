// api/_promo.js — promo codes, read from the PROMO_CODES environment variable.
// (The leading underscore keeps Vercel from turning this file into a function.)
//
// PROMO_CODES is JSON:
//   { "partner": ["CODE1", "CODE2"], "access": ["code3"] }
// partner: 10% off a bundle (checked case-insensitively, stored upper case)
// access:  the homepage "Enter AP" code for free leaderboard play (lower case)

function promoCodes() {
  let parsed = {};
  try { parsed = JSON.parse(process.env.PROMO_CODES || '{}') || {}; } catch (e) {
    console.error('[promo] PROMO_CODES is not valid JSON');
  }
  const list = (v) => (Array.isArray(v) ? v : []).map(String);
  return {
    partner: list(parsed.partner).map(c => c.trim().toUpperCase()).filter(Boolean),
    access:  list(parsed.access).map(c => c.trim().toLowerCase()).filter(Boolean),
  };
}

function isPartnerCode(code) {
  return !!code && promoCodes().partner.indexOf(String(code).trim().toUpperCase()) !== -1;
}

function isAccessCode(code) {
  return !!code && promoCodes().access.indexOf(String(code).trim().toLowerCase()) !== -1;
}

module.exports = { promoCodes, isPartnerCode, isAccessCode };
