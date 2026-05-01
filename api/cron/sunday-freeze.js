// api/cron/sunday-freeze.js
// Runs Sunday 00:00 UTC — emails final standings, no archive/reset yet.
const { getDb } = require('../db');
const { getISOWeekAndYear } = require('../utils');

function isAuthorised(req) {
  return req.headers.authorization === `Bearer ${process.env.CRON_SECRET}`;
}

async function sendFreezeEmail(entries, week, year) {
  const top5  = entries.slice(0, 5);
  const lines = top5.length > 0
    ? top5.map((e, i) =>
        `${i + 1}. ${e.username} — ${e.best_score} pipes — ${e.total_attempts} attempts — ${e.email}`
      ).join('\n')
    : 'No entries this week.';

  const body = [
    `GamaJump — Week ${week} (${year}) Final Standings`,
    '',
    'Competition is now closed. Winners:',
    '',
    lines,
    '',
    `Frozen at: ${new Date().toUTCString()}`,
    'Leaderboard will be archived and reset Monday 00:00 UTC.'
  ].join('\n');

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: 'GamaJump <onboarding@resend.dev>',
      to: 'REMOVED',
      subject: `GamaJump — Week ${week} Final Standings (Competition Closed)`,
      text: body
    })
  });

  if (!response.ok) console.error('Freeze email failed:', await response.text());
  else console.log('[sunday-freeze] email sent for week', week, year);
}

module.exports = async function handler(req, res) {
  if (!isAuthorised(req)) return res.status(403).json({ error: 'Forbidden' });

  try {
    const sql = getDb();
    const { week, year } = getISOWeekAndYear(new Date());

    const entries = await sql`
      SELECT email, username, best_score, total_attempts, week_number, year
      FROM   leaderboard_entries
      ORDER  BY best_score DESC, total_attempts ASC
    `;

    await sendFreezeEmail(entries, week, year);

    console.log(`[sunday-freeze] emailed top ${Math.min(entries.length, 5)} for week ${week}/${year}`);
    return res.status(200).json({ ok: true, week, year, entries: entries.length });
  } catch (err) {
    console.error('[sunday-freeze] error:', err);
    return res.status(500).json({ error: err.message });
  }
};
