// api/leaderboard.js
// POST /api/leaderboard { gameToken, tryId } → on every player death, record the score
//      the server counted for that try (its PIPE_PASSED events), once per try
// GET  /api/leaderboard → return current-week top 20 + frozen flag
const { getDb } = require('./db');
const { getISOWeekAndYear } = require('./utils');
const store = require('./_game-store');

// Leaderboard is frozen all day Sunday UTC (day === 0).
// Sunday 00:00 the freeze email fires; Monday 00:00 the reset fires and the freeze lifts.
function isLeaderboardFrozen() {
  return new Date().getUTCDay() === 0;
}

async function handleScore(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  // The score, username and email all come from the server's record of the try,
  // never from the request: the browser only says which try has just ended.
  const { gameToken, tryId } = req.body || {};
  if (!gameToken || typeof gameToken !== 'string') {
    return res.status(400).json({ error: 'Missing game token' });
  }
  const wantedTry = tryId === undefined || tryId === null ? null : parseInt(tryId);
  if (wantedTry !== null && !(wantedTry > 0)) {
    return res.status(400).json({ error: 'Invalid try' });
  }

  let session, result;
  try {
    session = await store.getSession(gameToken);
    if (!session) return res.status(403).json({ error: 'Invalid or expired game token' });
    if (session.mode !== 'leaderboard' && session.mode !== 'promo') {
      return res.status(403).json({ error: 'This session does not play for the leaderboard' });
    }

    const sql = getDb();
    const finished = await store.getTry(gameToken, wantedTry);
    if (!finished) return res.status(409).json({ error: 'No finished try to submit' });

    // The death report may still be on its way: close the try here if it is still open
    if (finished.status === 'ACTIVE') {
      await sql`UPDATE game_tries SET status = 'FAILED', ended_at = NOW() WHERE id = ${finished.id} AND status = 'ACTIVE'`;
    }

    // Each finished try is submitted once
    const claimed = await sql`
      UPDATE game_tries SET submitted_at = NOW()
      WHERE id = ${finished.id} AND submitted_at IS NULL AND status = 'FAILED'
      RETURNING id
    `;
    if (!claimed.length) return res.status(409).json({ error: 'This try has already been submitted' });

    result = await store.evaluateTry(finished.id);

    let verdict = null;
    if (store.isFlagged(result)) verdict = 'REJECTED';
    else if (isLeaderboardFrozen()) verdict = 'FROZEN';
    else if (!session.email) verdict = 'NO_EMAIL';
    await sql`UPDATE game_tries SET submit_result = ${verdict || 'RECORDED'} WHERE id = ${finished.id}`;

    if (verdict === 'REJECTED') {
      console.warn('[leaderboard/score] try', finished.id, 'rejected by anti-cheat — critical flags:', result.criticalFlags.length, '| human score:', result.humanScore);
      return res.status(403).json({ error: 'Score not accepted: this try was flagged by the anti-cheat' });
    }
    // Silently skip score submissions while leaderboard is frozen
    if (verdict === 'FROZEN') return res.status(200).json({ ok: true, frozen: true });
    if (verdict === 'NO_EMAIL') return res.status(400).json({ error: 'Missing email on the session' });
  } catch (err) {
    console.error('[leaderboard/score] session check failed:', err.message);
    return res.status(500).json({ error: 'Failed to update score' });
  }

  const email    = session.email;
  const username = session.username;
  const numScore = result.serverScore;
  console.log('[leaderboard/score] recording a server-counted score of', numScore);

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
