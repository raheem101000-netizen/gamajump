// api/admin.js
// Protected admin endpoint — requires ?secret=SETUP_SECRET query param.
// Cron jobs also accepted via Authorization: Bearer CRON_SECRET header.
//
// GET /api/admin?action=setup&secret=X  → create DB tables
// GET /api/admin?action=reset&secret=X  → archive, email, clear leaderboard
const { getDb } = require('./db');
const { getISOWeekAndYear } = require('./utils');

// ── AUTH ─────────────────────────────────────────────────────────────────────
function isAuthorised(req) {
  const hasSetupSecret = !!process.env.SETUP_SECRET;
  const hasCronSecret  = !!process.env.CRON_SECRET;
  const secretMatch    = req.query.secret === process.env.SETUP_SECRET;
  const cronMatch      = req.headers.authorization === `Bearer ${process.env.CRON_SECRET}`;
  console.log('[admin] auth check — SETUP_SECRET set:', hasSetupSecret, '| CRON_SECRET set:', hasCronSecret, '| query secret match:', secretMatch, '| cron header match:', cronMatch);
  if (req.query.secret && secretMatch) return true;
  if (hasCronSecret && cronMatch) return true;
  return false;
}

// ── SETUP ────────────────────────────────────────────────────────────────────
async function handleSetup(res) {
  const sql = getDb();

  await sql`
    CREATE TABLE IF NOT EXISTS leaderboard_entries (
      id             SERIAL PRIMARY KEY,
      email          VARCHAR(255) UNIQUE NOT NULL,
      username       VARCHAR(16)  NOT NULL,
      best_score     INTEGER      NOT NULL DEFAULT 0,
      total_attempts INTEGER      NOT NULL DEFAULT 0,
      week_number    INTEGER      NOT NULL,
      year           INTEGER      NOT NULL,
      created_at     TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at     TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS leaderboard_archive (
      id             SERIAL PRIMARY KEY,
      email          VARCHAR(255) NOT NULL,
      username       VARCHAR(16)  NOT NULL,
      best_score     INTEGER      NOT NULL DEFAULT 0,
      total_attempts INTEGER      NOT NULL DEFAULT 0,
      week_number    INTEGER      NOT NULL,
      year           INTEGER      NOT NULL,
      created_at     TIMESTAMP WITH TIME ZONE,
      updated_at     TIMESTAMP WITH TIME ZONE,
      archived_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `;

  return res.status(200).json({ ok: true, message: 'Tables created successfully' });
}

// ── WEEKLY RESET ──────────────────────────────────────────────────────────────
async function sendWeeklyEmail(entries, week, year) {
  const top5  = entries.slice(0, 5);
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

  if (!response.ok) console.error('Weekly email failed:', await response.text());
}

async function handleReset(res) {
  const sql = getDb();

  const entries = await sql`
    SELECT email, username, best_score, total_attempts, week_number, year, created_at, updated_at
    FROM   leaderboard_entries
    ORDER  BY best_score DESC, total_attempts ASC
  `;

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

  try { await sendWeeklyEmail(entries, week, year); } catch (e) { console.error('Email error:', e); }

  await sql`DELETE FROM leaderboard_entries`;

  console.log(`Weekly reset: archived ${entries.length} entries for week ${week}/${year}`);
  return res.status(200).json({ ok: true, archived: entries.length, week, year });
}

// ── MAIN HANDLER ──────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  console.log('[admin] request — method:', req.method, '| action:', req.query.action);
  if (!isAuthorised(req)) return res.status(403).json({ error: 'Forbidden' });

  try {
    const action = req.query.action;
    if (action === 'setup') return await handleSetup(res);
    if (action === 'reset') return await handleReset(res);
    return res.status(400).json({ error: 'Unknown action. Use action=setup or action=reset' });
  } catch (err) {
    console.error('admin error:', err);
    return res.status(500).json({ error: err.message });
  }
};
