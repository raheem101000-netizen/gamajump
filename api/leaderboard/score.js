// POST /api/leaderboard/score
// Called every time a player dies. Upserts best_score and increments total_attempts.
const { getDb } = require('../db');
const { getISOWeekAndYear } = require('../utils');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const { email, username, score } = req.body || {};
  if (!email || !username || score === undefined || score === null) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const numScore = parseInt(score);
  if (isNaN(numScore) || numScore < 0) {
    return res.status(400).json({ error: 'Invalid score' });
  }

  const { week, year } = getISOWeekAndYear(new Date());

  try {
    const sql = getDb();

    await sql`
      INSERT INTO leaderboard_entries
        (email, username, best_score, total_attempts, week_number, year, created_at, updated_at)
      VALUES
        (${email}, ${username}, ${numScore}, 1, ${week}, ${year}, NOW(), NOW())
      ON CONFLICT (email) DO UPDATE SET
        username       = EXCLUDED.username,
        best_score     = GREATEST(leaderboard_entries.best_score, EXCLUDED.best_score),
        total_attempts = leaderboard_entries.total_attempts + 1,
        week_number    = EXCLUDED.week_number,
        year           = EXCLUDED.year,
        updated_at     = NOW()
    `;

    const top20 = await sql`
      SELECT username, best_score, total_attempts
      FROM   leaderboard_entries
      WHERE  week_number = ${week} AND year = ${year}
      ORDER  BY best_score DESC, total_attempts ASC
      LIMIT  20
    `;

    return res.status(200).json({ ok: true, leaderboard: top20 });
  } catch (err) {
    console.error('leaderboard/score error:', err);
    return res.status(500).json({ error: 'Failed to update score' });
  }
};
