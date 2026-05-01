// api/cron/monday-reset.js
// Runs Monday 00:00 UTC — archives leaderboard_entries and wipes them.
// The frozen state (Sunday UTC day check) automatically lifts once Monday begins.
const { getDb } = require('../db');
const { getISOWeekAndYear } = require('../utils');

function isAuthorised(req) {
  return req.headers.authorization === `Bearer ${process.env.CRON_SECRET}`;
}

module.exports = async function handler(req, res) {
  if (!isAuthorised(req)) return res.status(403).json({ error: 'Forbidden' });

  try {
    const sql = getDb();

    const entries = await sql`
      SELECT email, username, best_score, total_attempts, week_number, year, created_at, updated_at
      FROM   leaderboard_entries
      ORDER  BY best_score DESC, total_attempts ASC
    `;

    // Derive week/year from entries; fall back to yesterday (the Sunday just ended)
    const prevDate = new Date();
    prevDate.setUTCDate(prevDate.getUTCDate() - 1);
    const { week, year } = entries.length > 0
      ? { week: entries[0].week_number, year: entries[0].year }
      : getISOWeekAndYear(prevDate);

    for (const e of entries) {
      await sql`
        INSERT INTO leaderboard_archive
          (email, username, best_score, total_attempts, week_number, year, created_at, updated_at)
        VALUES
          (${e.email}, ${e.username}, ${e.best_score}, ${e.total_attempts},
           ${e.week_number}, ${e.year}, ${e.created_at}, ${e.updated_at})
      `;
    }

    await sql`DELETE FROM leaderboard_entries`;

    console.log(`[monday-reset] archived ${entries.length} entries for week ${week}/${year}`);
    return res.status(200).json({ ok: true, archived: entries.length, week, year });
  } catch (err) {
    console.error('[monday-reset] error:', err);
    return res.status(500).json({ error: err.message });
  }
};
