// api/setup-db.js — run once via GET /api/setup-db?secret=YOUR_SETUP_SECRET
const { getDb } = require('./db');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  if (req.query.secret !== process.env.SETUP_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  try {
    const sql = getDb();

    await sql`
      CREATE TABLE IF NOT EXISTS leaderboard_entries (
        id            SERIAL PRIMARY KEY,
        email         VARCHAR(255) UNIQUE NOT NULL,
        username      VARCHAR(16)  NOT NULL,
        best_score    INTEGER      NOT NULL DEFAULT 0,
        total_attempts INTEGER     NOT NULL DEFAULT 0,
        week_number   INTEGER      NOT NULL,
        year          INTEGER      NOT NULL,
        created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS leaderboard_archive (
        id            SERIAL PRIMARY KEY,
        email         VARCHAR(255) NOT NULL,
        username      VARCHAR(16)  NOT NULL,
        best_score    INTEGER      NOT NULL DEFAULT 0,
        total_attempts INTEGER     NOT NULL DEFAULT 0,
        week_number   INTEGER      NOT NULL,
        year          INTEGER      NOT NULL,
        created_at    TIMESTAMP WITH TIME ZONE,
        updated_at    TIMESTAMP WITH TIME ZONE,
        archived_at   TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `;

    return res.status(200).json({ ok: true, message: 'Tables created successfully' });
  } catch (err) {
    console.error('setup-db error:', err);
    return res.status(500).json({ error: err.message });
  }
};
