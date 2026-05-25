// api/refer.js
// POST /api/refer — save affiliate application and send notification emails
const { getDb } = require('./db');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { name, email } = req.body || {};

  if (!name || String(name).trim().length < 2) {
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!email || !String(email).includes('@')) {
    return res.status(400).json({ error: 'Valid email is required' });
  }

  const cleanName  = String(name).trim();
  const cleanEmail = String(email).trim().toLowerCase();

  try {
    const sql = getDb();

    // Ensure table exists
    await sql`
      CREATE TABLE IF NOT EXISTS referral_applications (
        id         SERIAL PRIMARY KEY,
        name       VARCHAR(255),
        email      VARCHAR(255),
        status     VARCHAR(50) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;

    // Save application
    await sql`
      INSERT INTO referral_applications (name, email)
      VALUES (${cleanName}, ${cleanEmail})
    `;
    console.log(`[refer] application saved — name: ${cleanName} | email: ${cleanEmail}`);

  } catch (dbErr) {
    console.error('[refer] DB error:', dbErr.message);
    return res.status(500).json({ error: 'Failed to save application. Please try again.' });
  }

  const apiKey = process.env.RESEND_API_KEY || 'REMOVED';
  const dateStr = new Date().toUTCString();

  // ── Notification email to GamaJump ──
  try {
    const notifyRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from:    'GamaJump <onboarding@resend.dev>',
        to:      'REMOVED',
        subject: `New Affiliate Application — ${cleanName}`,
        text:    [
          `New affiliate application received.`,
          ``,
          `Name:  ${cleanName}`,
          `Email: ${cleanEmail}`,
          `Date:  ${dateStr}`
        ].join('\n')
      })
    });
    console.log('[refer] notify email status:', notifyRes.status);
  } catch (emailErr) {
    console.error('[refer] notify email failed:', emailErr.message);
  }

  // ── Confirmation email to applicant ──
  try {
    const confirmRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from:    'GamaJump <onboarding@resend.dev>',
        to:      cleanEmail,
        subject: 'GamaJump — Affiliate Application Received',
        text:    [
          `Hi ${cleanName},`,
          ``,
          `We received your affiliate application for GamaJump.`,
          ``,
          `If approved, you'll earn 20% of every sale made through your unique promo code. We'll be in touch within 48 hours.`,
          ``,
          `— The GamaJump Team`,
          `gamajump.online`
        ].join('\n')
      })
    });
    console.log('[refer] confirm email status:', confirmRes.status);
  } catch (emailErr) {
    console.error('[refer] confirm email failed:', emailErr.message);
  }

  return res.status(200).json({ ok: true });
};
