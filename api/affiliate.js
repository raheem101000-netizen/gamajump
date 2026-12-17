// api/affiliate.js
// GET /api/affiliate?code=YOURCODE
// Returns stats for an affiliate promo code — no customer PII exposed
const { getDb } = require('./db');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-cache, no-store');

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const code = (req.query.code || '').trim().toUpperCase();
  if (!code) {
    return res.status(400).json({ error: 'Missing code parameter' });
  }

  try {
    const sql = getDb();

    const rows = await sql`
      SELECT
        created_at,
        email,
        ROUND((amount * 0.20) / 100.0, 2) AS earnings
      FROM promo_code_sales
      WHERE UPPER(promo_code) = ${code}
      ORDER BY created_at DESC
    `;

    const total_sales      = rows.length;
    const total_earnings   = rows.reduce((sum, r) => sum + parseFloat(r.earnings), 0);
    const unique_customers = new Set(rows.map(r => r.email).filter(e => e && e.trim() !== '')).size;

    // email intentionally excluded from sales array
    const sales = rows.map(r => ({
      date:     r.created_at,
      earnings: parseFloat(r.earnings)
    }));

    return res.status(200).json({
      code,
      total_sales,
      unique_customers,
      total_earnings: Math.round(total_earnings * 100) / 100,
      sales
    });

  } catch (err) {
    console.error('[affiliate] DB error:', err.message);
    return res.status(500).json({ error: 'Failed to fetch affiliate data' });
  }
};
