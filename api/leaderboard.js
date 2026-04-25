// api/leaderboard.js
// Handles two routes via req.url path detection:
//   POST /api/leaderboard/score  → upsert score on every player death
//   GET  /api/leaderboard/top    → return current-week top 20
const { getDb } = require('./db');
const { getISOWeekAndYear } = require('./utils');

async function handleScore(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const { email, username, score } = req.body || {};
  console.log('[leaderboard/score] body — email:', email, '| username:', username, '| score:', score);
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
      ON CONFLICT ON CONSTRAINT leaderboard_entries_email_week_year_unique DO UPDATE SET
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
    console.error('leaderboard score error:', err);
    return res.status(500).json({ error: 'Failed to update score' });
  }
}

async function handleTop(req, res) {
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
    console.error('leaderboard top error:', err);
    res.setHeader('Cache-Control', 'no-cache, no-store');
    return res.status(200).json({ leaderboard: [], week, year });
  }
}

module.exports = async function handler(req, res) {
  console.log('[leaderboard] request — method:', req.method, '| url:', req.url);
  if (req.method === 'POST') return handleScore(req, res);
  if (req.method === 'GET')  return handleTop(req, res);
  return res.status(405).end();
};
