// api/leaderboard.js
// POST /api/leaderboard → upsert score on every player death
// GET  /api/leaderboard → return current-week top 20 + frozen flag
const { getDb } = require('./db');
const { getISOWeekAndYear } = require('./utils');

// Leaderboard is frozen all day Sunday UTC (day === 0).
// Sunday 00:00 the freeze email fires; Monday 00:00 the reset fires and the freeze lifts.
function isLeaderboardFrozen() {
  return new Date().getUTCDay() === 0;
}

async function handleScore(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  // Silently reject score submissions while leaderboard is frozen
  if (isLeaderboardFrozen()) {
    return res.status(200).json({ ok: true, frozen: true });
  }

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

  // ── Score log — runs first, isolated, never blocks main flow ──
  try {
    const sql = getDb();
    await sql`
      CREATE TABLE IF NOT EXISTS score_log (
        id          SERIAL PRIMARY KEY,
        email       VARCHAR(255),
        username    VARCHAR(255),
        score       INTEGER,
        week_number INTEGER,
        year        INTEGER,
        mode        VARCHAR(50),
        created_at  TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`
      INSERT INTO score_log (email, username, score, week_number, year, mode)
      VALUES (${email}, ${username}, ${numScore}, ${week}, ${year}, ${'leaderboard'})
    `;
    console.log('[leaderboard/score] score_log insert OK');
  } catch (logErr) {
    console.error('[leaderboard/score] score_log insert failed (non-fatal):', logErr.message);
  }

  try {
    const sql = getDb();

    console.log('[leaderboard/score] inserting — week:', week, 'year:', year);
    await sql`
      INSERT INTO leaderboard_entries
        (email, username, best_score, total_attempts, week_number, year, created_at, updated_at)
      VALUES
        (${email}, ${username}, ${numScore}, 1, ${week}, ${year}, NOW(), NOW())
      ON CONFLICT (email, week_number, year) DO UPDATE SET
        username       = EXCLUDED.username,
        best_score     = GREATEST(leaderboard_entries.best_score, EXCLUDED.best_score),
        total_attempts = leaderboard_entries.total_attempts + 1,
        week_number    = EXCLUDED.week_number,
        year           = EXCLUDED.year,
        updated_at     = NOW()
    `;
    console.log('[leaderboard/score] upsert OK');

    const top20 = await sql`
      SELECT username, best_score, total_attempts
      FROM   leaderboard_entries
      WHERE  week_number = ${week} AND year = ${year}
      ORDER  BY best_score DESC, total_attempts ASC
      LIMIT  20
    `;
    console.log('[leaderboard/score] top20 count:', top20.length);

    return res.status(200).json({ ok: true, leaderboard: top20 });
  } catch (err) {
    console.error('[leaderboard/score] DB error — message:', err.message, '| code:', err.code, '| detail:', err.detail, '| stack:', err.stack);
    return res.status(500).json({ error: 'Failed to update score' });
  }
}

async function handleTop(req, res) {
  if (req.method !== 'GET') return res.status(405).end();

  const frozen = isLeaderboardFrozen();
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
    return res.status(200).json({ leaderboard: top20, week, year, frozen });
  } catch (err) {
    console.error('leaderboard top error:', err);
    res.setHeader('Cache-Control', 'no-cache, no-store');
    return res.status(200).json({ leaderboard: [], week, year, frozen });
  }
}

module.exports = async function handler(req, res) {
  console.log('[leaderboard] request — method:', req.method, '| url:', req.url);
  if (req.method === 'POST') return handleScore(req, res);
  if (req.method === 'GET')  return handleTop(req, res);
  return res.status(405).end();
};
