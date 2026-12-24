// api/_game-store.js — game sessions, tries and their events, kept in the database.
//
// Each file in api/ runs as its own serverless function on Vercel, so memory is never
// shared between start-session, start-try, game-event and leaderboard. They share
// their state through these tables instead.
// (The leading underscore keeps Vercel from turning this file into a function.)
//
// game_sessions  one row per game token (a Stripe checkout session id, or a promo token)
// game_tries     one row per try: status, the server-counted score, anti-cheat result,
//                and when it was submitted to the leaderboard (once only)
// game_events    the flap / pipe / round events of each try, as they arrived
const crypto = require('crypto');
const { getDb } = require('./db');

// ── ANTI-CHEAT RULES ─────────────────────────────────────────────────────────
const JUMP_VELOCITY = -6.2;           // must match `jump` in public/play.html
const MIN_PIPE_INTERVAL_MS = 1100;
const MAX_PIPE_INTERVAL_MS = 1700;
const MIN_FLAP_INTERVAL_MS = 80;
const MIN_REACTION_VARIANCE_MS = 15;
const IDENTICAL_FLAP_THRESHOLD = 5;
// A steady hover repeats the same physics, so a human also has runs of 5 near-identical
// flap gaps now and then. Only flag a try when most of its 5-flap windows are that even.
const BOT_TIGHT_WINDOW_SHARE = 0.8;
const BOT_MIN_FLAP_INTERVALS = 20;
const CRITICAL_FLAGS = [
  'PHYSICS_MANIPULATION_VELOCITY', 'BOT_DETECTED_CONSISTENT_TIMING', 'ROUND_SKIP_DETECTED',
  'FALSE_WIN_CLAIM', 'PIPE_INDEX_MANIPULATION', 'INHUMAN_FLAP_SPEED'
];

// ── SCHEMA ───────────────────────────────────────────────────────────────────
let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    const sql = getDb();
    schemaReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS game_sessions (
          game_token      VARCHAR(255) PRIMARY KEY,
          mode            VARCHAR(20)  NOT NULL,
          username        VARCHAR(255) NOT NULL,
          email           VARCHAR(255),
          bundle          VARCHAR(50),
          amount_paid     VARCHAR(20),
          tries_remaining INTEGER      NOT NULL DEFAULT 0,
          wins            INTEGER      NOT NULL DEFAULT 0,
          created_at      TIMESTAMPTZ  DEFAULT NOW(),
          updated_at      TIMESTAMPTZ  DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS game_tries (
          id              BIGSERIAL    PRIMARY KEY,
          game_token      VARCHAR(255) NOT NULL REFERENCES game_sessions(game_token),
          status          VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
          started_at      TIMESTAMPTZ  DEFAULT NOW(),
          ended_at        TIMESTAMPTZ,
          end_ts          BIGINT,
          server_score    INTEGER      NOT NULL DEFAULT 0,
          rounds_complete INTEGER      NOT NULL DEFAULT 0,
          flags           JSONB        NOT NULL DEFAULT '[]'::jsonb,
          human_score     INTEGER,
          win_code        VARCHAR(20),
          submitted_at    TIMESTAMPTZ,
          submit_result   VARCHAR(20)
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS game_tries_token_idx ON game_tries (game_token, id)`;
      await sql`
        CREATE TABLE IF NOT EXISTS game_events (
          id         BIGSERIAL   PRIMARY KEY,
          try_id     BIGINT      NOT NULL REFERENCES game_tries(id),
          kind       VARCHAR(20) NOT NULL,
          ts         BIGINT,
          data       JSONB       NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS game_events_try_idx ON game_events (try_id, id)`;
    })().catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// ── SESSIONS ─────────────────────────────────────────────────────────────────
// Save (or refresh) the session of a paid Stripe checkout.
async function saveStripeSession(stripeSession, triesRemaining) {
  await ensureSchema();
  const sql = getDb();
  const meta = stripeSession.metadata || {};
  const mode = meta.game_mode === 'Challenge Mode' ? 'challenge' : 'leaderboard';
  const email = stripeSession.customer_email || (stripeSession.customer_details && stripeSession.customer_details.email) || '';
  const amountPaid = stripeSession.amount_total ? '$' + (stripeSession.amount_total / 100).toFixed(2) : 'unknown';
  await sql`
    INSERT INTO game_sessions (game_token, mode, username, email, bundle, amount_paid, tries_remaining)
    VALUES (${stripeSession.id}, ${mode}, ${meta.username || ''}, ${email},
            ${meta.bundle_id || meta.plan || 'unknown'}, ${amountPaid}, ${triesRemaining})
    ON CONFLICT (game_token) DO UPDATE SET
      tries_remaining = EXCLUDED.tries_remaining,
      email           = COALESCE(NULLIF(EXCLUDED.email, ''), game_sessions.email),
      updated_at      = NOW()
  `;
}

// A session for a player who entered a valid access code (free leaderboard play).
async function createPromoSession(username, email) {
  await ensureSchema();
  const sql = getDb();
  const token = 'promo_' + crypto.randomUUID();
  await sql`
    INSERT INTO game_sessions (game_token, mode, username, email, bundle, amount_paid, tries_remaining)
    VALUES (${token}, 'promo', ${username}, ${email}, 'promo', '$0.00', 999)
  `;
  return token;
}

async function getSession(token) {
  if (!token || typeof token !== 'string') return null;
  await ensureSchema();
  const sql = getDb();
  const rows = await sql`SELECT * FROM game_sessions WHERE game_token = ${token}`;
  return rows[0] || null;
}

// ── TRIES ────────────────────────────────────────────────────────────────────
// Start a new try; a try left ACTIVE by a refreshed page is closed as ABANDONED.
async function startTry(token, triesRemaining) {
  await ensureSchema();
  const sql = getDb();
  await sql`
    UPDATE game_tries SET status = 'ABANDONED', ended_at = NOW()
    WHERE game_token = ${token} AND status = 'ACTIVE'
  `;
  const rows = await sql`
    INSERT INTO game_tries (game_token) VALUES (${token}) RETURNING id
  `;
  await sql`
    UPDATE game_sessions SET tries_remaining = ${triesRemaining}, updated_at = NOW()
    WHERE game_token = ${token}
  `;
  return Number(rows[0].id);
}

async function getTry(token, tryId) {
  const sql = getDb();
  const rows = tryId
    ? await sql`SELECT * FROM game_tries WHERE game_token = ${token} AND id = ${tryId}`
    : await sql`SELECT * FROM game_tries WHERE game_token = ${token} ORDER BY id DESC LIMIT 1`;
  return rows[0] || null;
}

async function getActiveTry(token) {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM game_tries WHERE game_token = ${token} AND status = 'ACTIVE'
    ORDER BY id DESC LIMIT 1
  `;
  return rows[0] || null;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Keep only the fields the anti-cheat reads.
function cleanEvent(kind, data) {
  if (kind === 'FLAP') {
    return { timestamp: num(data.timestamp), birdY: num(data.birdY), velocity: num(data.velocity) };
  }
  if (kind === 'PIPE_PASSED') {
    return { timestamp: num(data.timestamp), pipeIndex: num(data.pipeIndex), birdY: num(data.birdY), roundNumber: num(data.roundNumber) };
  }
  if (kind === 'ROUND_COMPLETE') {
    return { roundNumber: num(data.roundNumber), timestamp: num(data.timestamp) };
  }
  return null;
}

// Record a FLAP / PIPE_PASSED / ROUND_COMPLETE event on the token's current try.
// Returns 'ok', 'no-session' or 'no-try'.
async function addEvent(token, kind, data) {
  const clean = cleanEvent(kind, data || {});
  if (!clean) return 'no-try';
  await ensureSchema();
  const sql = getDb();
  const ts = clean.timestamp;
  const rows = await sql`
    INSERT INTO game_events (try_id, kind, ts, data)
    SELECT t.id, ${kind}, ${ts}, ${JSON.stringify(clean)}::jsonb
    FROM (
      SELECT id, status, ended_at, end_ts FROM game_tries
      WHERE game_token = ${token}
      ORDER BY id DESC LIMIT 1
    ) t
    WHERE t.status = 'ACTIVE'
       -- an event that arrives just after the death report still counts if the browser sent it before
       OR (t.ended_at > NOW() - INTERVAL '15 seconds'
           AND t.end_ts IS NOT NULL AND ${ts}::bigint <= t.end_ts)
    RETURNING try_id
  `;
  if (rows.length) return 'ok';
  return (await getSession(token)) ? 'no-try' : 'no-session';
}

async function addFlag(tryId, reason, details) {
  const sql = getDb();
  const flag = { reason, details, severity: CRITICAL_FLAGS.includes(reason) ? 'CRITICAL' : 'WARNING', timestamp: Date.now() };
  await sql`
    INSERT INTO game_events (try_id, kind, ts, data)
    VALUES (${tryId}, 'FLAG', ${flag.timestamp}, ${JSON.stringify(flag)}::jsonb)
  `;
}

// The player died: close the token's current try. Returns the try, or null if none was active.
async function endTry(token, endTs) {
  const sql = getDb();
  const rows = await sql`
    UPDATE game_tries SET status = 'FAILED', ended_at = NOW(), end_ts = ${num(endTs)}
    WHERE id = (SELECT id FROM game_tries WHERE game_token = ${token} AND status = 'ACTIVE'
                ORDER BY id DESC LIMIT 1)
      AND status = 'ACTIVE'
    RETURNING *
  `;
  return rows[0] || null;
}

// ── ANTI-CHEAT EVALUATION ────────────────────────────────────────────────────
// Replays a try's events in the order the browser sent them and counts the score
// (pipes passed), rounds and anti-cheat flags on the server.
function evaluateEvents(events) {
  const flags = [];
  const flag = (reason, details, timestamp) => flags.push({
    reason, details, severity: CRITICAL_FLAGS.includes(reason) ? 'CRITICAL' : 'WARNING', timestamp
  });
  const flapIntervals = [];
  let flapWindows = 0;
  let tightWindows = 0;
  let lastFlap = null;
  let lastPipe = null;
  let pipes = 0;
  let roundsComplete = 0;
  const roundTimestamps = [];

  for (const e of events) {
    const d = e.data || {};
    if (e.kind === 'FLAP') {
      if (lastFlap) {
        const interval = d.timestamp - lastFlap.timestamp;
        if (interval < MIN_FLAP_INTERVAL_MS) flag('INHUMAN_FLAP_SPEED', { interval }, d.timestamp);
        flapIntervals.push(interval);
        if (flapIntervals.length >= IDENTICAL_FLAP_THRESHOLD) {
          const recent = flapIntervals.slice(-IDENTICAL_FLAP_THRESHOLD);
          const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
          const variance = recent.reduce((a, b) => a + Math.abs(b - avg), 0) / recent.length;
          flapWindows += 1;
          if (variance < MIN_REACTION_VARIANCE_MS) tightWindows += 1;
        }
      }
      if (Math.abs(d.velocity - JUMP_VELOCITY) > 1.5) flag('PHYSICS_MANIPULATION_VELOCITY', { reported: d.velocity, expected: JUMP_VELOCITY }, d.timestamp);
      lastFlap = d;
    } else if (e.kind === 'PIPE_PASSED') {
      // Pipe spacing is only checked within a round: the challenge pauses between rounds.
      if (lastPipe && lastPipe.roundNumber === d.roundNumber) {
        const interval = d.timestamp - lastPipe.timestamp;
        if (interval < MIN_PIPE_INTERVAL_MS || interval > MAX_PIPE_INTERVAL_MS) flag('IMPOSSIBLE_PIPE_TIMING', { interval }, d.timestamp);
      }
      if (d.pipeIndex !== pipes) flag('PIPE_INDEX_MANIPULATION', { reported: d.pipeIndex, expected: pipes }, d.timestamp);
      pipes += 1;
      lastPipe = d;
    } else if (e.kind === 'ROUND_COMPLETE') {
      if (d.roundNumber !== roundsComplete + 1) flag('ROUND_SKIP_DETECTED', { reported: d.roundNumber, expected: roundsComplete + 1 }, d.timestamp);
      roundsComplete = d.roundNumber;
      roundTimestamps.push(d.timestamp);
      if (roundTimestamps.length >= 2) {
        const roundDuration = d.timestamp - roundTimestamps[roundTimestamps.length - 2];
        if (roundDuration < 5000) flag('ROUND_TOO_FAST', { duration: roundDuration, round: d.roundNumber }, d.timestamp);
      }
    } else if (e.kind === 'FLAG') {
      flags.push(d);
    }
  }

  if (flapIntervals.length >= BOT_MIN_FLAP_INTERVALS && tightWindows / flapWindows >= BOT_TIGHT_WINDOW_SHARE) {
    flag('BOT_DETECTED_CONSISTENT_TIMING', { tightWindows, flapWindows }, lastFlap && lastFlap.timestamp);
  }

  let humanScore = 100;
  flags.forEach((f) => {
    if (f.severity === 'CRITICAL') humanScore -= 40;
    if (f.severity === 'WARNING') humanScore -= 10;
  });
  if (flapIntervals.length > 10) {
    const avg = flapIntervals.reduce((a, b) => a + b, 0) / flapIntervals.length;
    const variance = flapIntervals.reduce((a, b) => a + Math.abs(b - avg), 0) / flapIntervals.length;
    if (variance > 50) humanScore = Math.min(100, humanScore + 5);
    if (variance < 20) humanScore -= 20;
  }
  humanScore = Math.max(0, Math.min(100, humanScore));

  const criticalFlags = flags.filter((f) => f.severity === 'CRITICAL');
  return { serverScore: pipes, roundsComplete, flags, criticalFlags, humanScore };
}

// Evaluate a try from its stored events and save the result on the try.
async function evaluateTry(tryId) {
  const sql = getDb();
  const events = await sql`
    SELECT kind, data FROM game_events WHERE try_id = ${tryId}
    ORDER BY ts ASC NULLS LAST, id ASC
  `;
  const result = evaluateEvents(events);
  await sql`
    UPDATE game_tries SET
      server_score    = ${result.serverScore},
      rounds_complete = ${result.roundsComplete},
      flags           = ${JSON.stringify(result.flags)}::jsonb,
      human_score     = ${result.humanScore}
    WHERE id = ${tryId}
  `;
  return result;
}

// Flagged by the anti-cheat: any critical flag, or a human score under 50
// (the same test a challenge win must pass).
function isFlagged(result) {
  return result.criticalFlags.length > 0 || result.humanScore < 50;
}

module.exports = {
  ensureSchema, saveStripeSession, createPromoSession, getSession,
  startTry, getTry, getActiveTry, addEvent, addFlag, endTry,
  evaluateEvents, evaluateTry, isFlagged
};
