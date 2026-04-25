// GET /api/cron/weekly-reset — runs every Monday 00:00 UTC via Vercel Cron
// 1. Archives leaderboard_entries → leaderboard_archive
// 2. Emails top-5 results to REMOVED (plain text)
// 3. Clears leaderboard_entries for the new week
const { getDb } = require('../db');
const { getISOWeekAndYear } = require('../utils');

async function sendWeeklyEmail(entries, week, year) {
  const top5 = entries.slice(0, 5);
  const lines = top5.length > 0
    ? top5.map((e, i) => `${i + 1}. ${e.username} — ${e.best_score} pipes — ${e.total_attempts} attempts — ${e.email}`).join('\n')
    : 'No entries this week.';

  const body = [
    `GamaJump — Week ${week} (${year}) Final Results`,
    '',
    'Top 5 Final Standings:',
    '',
    lines,
    '',
    `Archived: ${new Date().toUTCString()}`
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
      subject: `GamaJump — Week ${week} Final Results`,
      text: body
    })
  });

  if (!response.ok) {
    console.error('Weekly email failed:', await response.text());
  }
}

module.exports = async function handler(req, res) {
  // Vercel automatically sends Authorization: Bearer <CRON_SECRET>
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const sql = getDb();

    // Fetch everything ordered best-first
    const entries = await sql`
      SELECT email, username, best_score, total_attempts, week_number, year, created_at, updated_at
      FROM   leaderboard_entries
      ORDER  BY best_score DESC, total_attempts ASC
    `;

    // Determine which week we're archiving
    const prevDate = new Date();
    prevDate.setUTCDate(prevDate.getUTCDate() - 1);
    const { week, year } = entries.length > 0
      ? { week: entries[0].week_number, year: entries[0].year }
      : getISOWeekAndYear(prevDate);

    // Archive all entries
    if (entries.length > 0) {
      for (const e of entries) {
        await sql`
          INSERT INTO leaderboard_archive
            (email, username, best_score, total_attempts, week_number, year, created_at, updated_at)
          VALUES
            (${e.email}, ${e.username}, ${e.best_score}, ${e.total_attempts},
             ${e.week_number}, ${e.year}, ${e.created_at}, ${e.updated_at})
        `;
      }
    }

    // Send results email
    try {
      await sendWeeklyEmail(entries, week, year);
    } catch (emailErr) {
      console.error('Weekly email error:', emailErr);
    }

    // Clear leaderboard for new week
    await sql`DELETE FROM leaderboard_entries`;

    console.log(`Weekly reset: archived ${entries.length} entries for week ${week}/${year}`);
    return res.status(200).json({ ok: true, archived: entries.length, week, year });
  } catch (err) {
    console.error('weekly-reset error:', err);
    return res.status(500).json({ error: err.message });
  }
};
