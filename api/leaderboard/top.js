// GET /api/leaderboard/top
// Returns top 20 for the current ISO week.
const { getDb } = require('../db');
const { getISOWeekAndYear } = require('../utils');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();

  const { week, year } = getISOWeekAndYear(new Date());

  try {
    const sql = getDb();

    const top20 = await sql`
      SELECT username, best_score, total_attempts
      FROM   leaderboard_entries
      WHERE  week_number = ${week} AND year = ${year}
      ORDER  BY best_score DESC, total_attempts ASC
      LIMIT  20
    `;

    res.setHeader('Cache-Control', 'no-cache, no-store');
    return res.status(200).json({ leaderboard: top20, week, year });
  } catch (err) {
    console.error('leaderboard/top error:', err);
    res.setHeader('Cache-Control', 'no-cache, no-store');
    return res.status(200).json({ leaderboard: [], week, year });
  }
};
