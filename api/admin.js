// api/admin.js
// Protected admin endpoint — requires ?secret=SETUP_SECRET query param.
// Cron jobs also accepted via Authorization: Bearer CRON_SECRET header.
//
// GET /api/admin?action=setup&secret=X  → create DB tables
// GET /api/admin?action=freeze&secret=X → Sunday: email final standings (no reset)
// GET /api/admin?action=reset&secret=X  → Monday: archive + clear leaderboard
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
    CREATE TABLE IF NOT EXISTS promo_code_sales (
      id                SERIAL PRIMARY KEY,
      promo_code        VARCHAR(50)  NOT NULL,
      email             VARCHAR(255),
      bundle            VARCHAR(50),
      amount            INTEGER      NOT NULL,
      currency          VARCHAR(10)  NOT NULL DEFAULT 'usd',
      stripe_session_id VARCHAR(255),
      created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW()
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

  // Migration: ensure compound unique constraint exists (the ON CONFLICT in leaderboard.js needs it)
  try {
    await sql`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'leaderboard_entries_email_week_year_unique'
            AND conrelid = 'leaderboard_entries'::regclass
        ) THEN
          ALTER TABLE leaderboard_entries
            ADD CONSTRAINT leaderboard_entries_email_week_year_unique
            UNIQUE (email, week_number, year);
        END IF;
      END
      $$
    `;
    console.log('[setup] compound unique constraint checked/applied');
  } catch (migErr) {
    console.error('[setup] migration warning:', migErr.message);
  }

  return res.status(200).json({ ok: true, message: 'Tables created successfully' });
}

// ── SUNDAY FREEZE — email final standings, no archive/reset yet ───────────────
async function sendFreezeEmail(entries, week, year) {
  const apiKey = process.env.RESEND_API_KEY || 'REMOVED';
  console.log('[admin/freeze] RESEND_API_KEY env set:', !!process.env.RESEND_API_KEY);
  console.log('[admin/freeze] using API key starting with:', apiKey.slice(0, 8) + '...');

  const top6  = entries.slice(0, 6);
  console.log('[admin/freeze] top6 count:', top6.length);

  const lines = top6.length > 0
    ? top6.map((e, i) =>
        `${i + 1}. ${e.username} — ${e.best_score} pipes — ${e.total_attempts} attempts — ${e.email}`
      ).join('\n')
    : 'No entries this week.';

  const body = [
    `GamaJump — Week ${week} (${year}) Final Standings`,
    '',
    'Competition is now closed. Winners:',
    '',
    lines,
    '',
    `Frozen at: ${new Date().toUTCString()}`,
    'Leaderboard will be archived and reset Monday 00:00 UTC.'
  ].join('\n');

  console.log('[admin/freeze] sending email to REMOVED ...');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: 'GamaJump <onboarding@resend.dev>',
      to: 'REMOVED',
      subject: `GamaJump — Week ${week} Final Standings (Competition Closed)`,
      text: body
    })
  });

  const resText = await response.text();
  console.log('[admin/freeze] Resend status:', response.status, '| body:', resText);

  if (!response.ok) {
    console.error('[admin/freeze] email FAILED — status:', response.status, '| body:', resText);
  } else {
    console.log('[admin/freeze] email sent OK for week', week, year);
  }
}

async function handleFreeze(res) {
  const sql = getDb();
  const { week, year } = getISOWeekAndYear(new Date());
  console.log('[admin/freeze] handleFreeze called — week:', week, 'year:', year);

  const entries = await sql`
    SELECT email, username, best_score, total_attempts, week_number, year
    FROM   leaderboard_entries
    WHERE  week_number = ${week} AND year = ${year}
    ORDER  BY best_score DESC, total_attempts ASC
  `;
  console.log('[admin/freeze] entries found for week', week, '/', year, ':', entries.length);

  try {
    await sendFreezeEmail(entries, week, year);
  } catch (emailErr) {
    console.error('[admin/freeze] sendFreezeEmail threw:', emailErr.message);
  }

  console.log(`[admin/freeze] done — emailed top ${Math.min(entries.length, 5)} for week ${week}/${year}`);
  return res.status(200).json({ ok: true, week, year, entries: entries.length });
}

// ── MONDAY RESET — archive + clear, no email (email sent Sunday) ──────────────
async function handleReset(res) {
  const sql = getDb();
  console.log('[admin/reset] handleReset called');

  const entries = await sql`
    SELECT email, username, best_score, total_attempts, week_number, year, created_at, updated_at
    FROM   leaderboard_entries
    ORDER  BY best_score DESC, total_attempts ASC
  `;
  console.log('[admin/reset] entries to archive:', entries.length);

  const prevDate = new Date();
  prevDate.setUTCDate(prevDate.getUTCDate() - 1);
  const { week, year } = entries.length > 0
    ? { week: entries[0].week_number, year: entries[0].year }
    : getISOWeekAndYear(prevDate);

  console.log('[admin/reset] archiving week:', week, 'year:', year);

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

  console.log(`[admin/reset] done — archived ${entries.length} entries for week ${week}/${year}, leaderboard cleared`);
  return res.status(200).json({ ok: true, archived: entries.length, week, year });
}

// ── PROMO CODE STATS ──────────────────────────────────────────────────────────
async function handlePromoStats(res) {
  const sql = getDb();

  const sales = await sql`
    SELECT promo_code, email, bundle, amount, currency, stripe_session_id, created_at
    FROM   promo_code_sales
    ORDER  BY created_at DESC
  `;

  const summary = {};
  for (const s of sales) {
    if (!summary[s.promo_code]) {
      summary[s.promo_code] = { total_sales: 0, total_revenue_cents: 0, currency: s.currency };
    }
    summary[s.promo_code].total_sales += 1;
    summary[s.promo_code].total_revenue_cents += s.amount;
  }

  console.log(`[admin/promo-stats] ${sales.length} promo sales found`);
  return res.status(200).json({ summary, sales });
}

// ── PROMO MONTHLY QUERY ───────────────────────────────────────────────────────
async function handlePromoMonthly(req, res) {
  const sql   = getDb();
  const month = parseInt(req.query.month);
  const year  = parseInt(req.query.year);

  if (!month || !year || month < 1 || month > 12) {
    return res.status(400).json({ error: 'Provide ?month=5&year=2026' });
  }

  const sales = await sql`
    SELECT promo_code, email, bundle, amount, currency, stripe_session_id, created_at
    FROM   promo_code_sales
    WHERE  EXTRACT(MONTH FROM created_at) = ${month}
      AND  EXTRACT(YEAR  FROM created_at) = ${year}
    ORDER  BY created_at DESC
  `;

  const summary = {};
  let grandTotal = 0;
  for (const s of sales) {
    if (!summary[s.promo_code]) {
      summary[s.promo_code] = { total_sales: 0, total_revenue_cents: 0, currency: s.currency };
    }
    summary[s.promo_code].total_sales         += 1;
    summary[s.promo_code].total_revenue_cents += s.amount;
    grandTotal += s.amount;
  }

  console.log(`[admin/promo-monthly] month=${month} year=${year} — ${sales.length} sales, grand_total=${grandTotal}`);
  return res.status(200).json({ month, year, summary, grand_total_cents: grandTotal, sales });
}

// ── PROMO MONTHLY EMAIL ───────────────────────────────────────────────────────
const MONTH_NAMES = ['January','February','March','April','May','June',
                     'July','August','September','October','November','December'];

async function handlePromoMonthlyEmail(res) {
  const sql = getDb();

  // Always report on the previous calendar month
  const now   = new Date();
  const month = now.getUTCMonth() === 0 ? 12 : now.getUTCMonth(); // 1-indexed
  const year  = now.getUTCMonth() === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
  const monthName = MONTH_NAMES[month - 1];

  console.log(`[admin/promo-monthly-email] reporting for ${monthName} ${year}`);

  const sales = await sql`
    SELECT promo_code, email, bundle, amount, currency, stripe_session_id, created_at
    FROM   promo_code_sales
    WHERE  EXTRACT(MONTH FROM created_at) = ${month}
      AND  EXTRACT(YEAR  FROM created_at) = ${year}
    ORDER  BY created_at DESC
  `;
  console.log(`[admin/promo-monthly-email] ${sales.length} sales found`);

  const summary = {};
  let grandTotal = 0;
  for (const s of sales) {
    if (!summary[s.promo_code]) {
      summary[s.promo_code] = { total_sales: 0, total_revenue_cents: 0 };
    }
    summary[s.promo_code].total_sales         += 1;
    summary[s.promo_code].total_revenue_cents += s.amount;
    grandTotal += s.amount;
  }

  const summaryLines = Object.entries(summary).map(([code, d]) =>
    `${code}: ${d.total_sales} sale${d.total_sales !== 1 ? 's' : ''} — $${(d.total_revenue_cents / 100).toFixed(2)}`
  ).join('\n') || 'None';

  const saleLines = sales.length === 0
    ? 'No promo code sales this month.'
    : ['CODE | EMAIL | BUNDLE | AMOUNT | DATE',
       ...sales.map(s =>
         `${s.promo_code} | ${s.email} | ${s.bundle} | $${(s.amount / 100).toFixed(2)} | ${new Date(s.created_at).toISOString().slice(0, 10)}`
       )].join('\n');

  const body = [
    `GamaJump — Promo Code Sales Report — ${monthName} ${year}`,
    '',
    '── SUMMARY BY CODE ──',
    summaryLines,
    '',
    `Grand Total: $${(grandTotal / 100).toFixed(2)} from ${sales.length} sale${sales.length !== 1 ? 's' : ''}`,
    '',
    '── ALL SALES ──',
    saleLines
  ].join('\n');

  const apiKey = process.env.RESEND_API_KEY || 'REMOVED';
  console.log('[admin/promo-monthly-email] sending email to REMOVED...');

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'GamaJump <onboarding@resend.dev>',
      to:   'REMOVED',
      subject: `GamaJump — Promo Code Sales Report — ${monthName} ${year}`,
      text: body
    })
  });

  const resText = await response.text();
  console.log('[admin/promo-monthly-email] Resend status:', response.status, '| body:', resText);
  if (!response.ok) {
    console.error('[admin/promo-monthly-email] email FAILED:', resText);
  } else {
    console.log('[admin/promo-monthly-email] email sent OK');
  }

  return res.status(200).json({ ok: true, month, year, month_name: monthName, sales: sales.length, grand_total_cents: grandTotal });
}

// ── AFFILIATE REFERRAL APPLICATION ───────────────────────────────────────────
// Public — no auth required. Accepts POST only.
async function handleRefer(req, res) {
  console.log('[refer] handleRefer called — method:', req.method);

  if (req.method !== 'POST') {
    console.log('[refer] rejected — not a POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = req.body || {};
  console.log('[refer] raw body received — name:', body.name, '| email:', body.email, '| body keys:', Object.keys(body));

  const { name, email } = body;

  if (!name || String(name).trim().length < 2) {
    console.log('[refer] validation failed — name missing or too short:', name);
    return res.status(400).json({ error: 'Name is required' });
  }
  if (!email || !String(email).includes('@')) {
    console.log('[refer] validation failed — invalid email:', email);
    return res.status(400).json({ error: 'Valid email is required' });
  }

  const cleanName  = String(name).trim();
  const cleanEmail = String(email).trim().toLowerCase();
  console.log('[refer] validated — cleanName:', cleanName, '| cleanEmail:', cleanEmail);

  try {
    const sql = getDb();
    await sql`
      CREATE TABLE IF NOT EXISTS referral_applications (
        id         SERIAL PRIMARY KEY,
        name       VARCHAR(255),
        email      VARCHAR(255),
        status     VARCHAR(50) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`
      INSERT INTO referral_applications (name, email)
      VALUES (${cleanName}, ${cleanEmail})
    `;
    console.log(`[refer] application saved — name: ${cleanName} | email: ${cleanEmail}`);
  } catch (dbErr) {
    console.error('[refer] DB error:', dbErr.message);
    return res.status(500).json({ error: 'Failed to save application. Please try again.' });
  }

  const apiKey = process.env.RESEND_API_KEY || 'REMOVED';
  console.log('[refer] RESEND_API_KEY env set:', !!process.env.RESEND_API_KEY, '| using key starting with:', apiKey.slice(0, 8) + '...');
  const dateStr = new Date().toUTCString();

  // Notification email to GamaJump
  try {
    console.log('[refer] sending notify email to REMOVED...');
    const notifyRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from:    'GamaJump <onboarding@resend.dev>',
        to:      'REMOVED',
        subject: `New Affiliate Application — ${cleanName}`,
        text:    [`New affiliate application received.`, ``, `Name:  ${cleanName}`, `Email: ${cleanEmail}`, `Date:  ${dateStr}`].join('\n')
      })
    });
    const notifyBody = await notifyRes.text();
    console.log('[refer] notify email status:', notifyRes.status, '| body:', notifyBody);
  } catch (emailErr) {
    console.error('[refer] notify email failed:', emailErr.message);
  }

  // Confirmation email to applicant
  try {
    console.log('[refer] sending confirm email to:', cleanEmail);
    const confirmRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from:    'GamaJump <onboarding@resend.dev>',
        to:      cleanEmail,
        subject: 'GamaJump — Affiliate Application Received',
        text:    [`Hi ${cleanName},`, ``, `We received your affiliate application for GamaJump.`, ``, `If approved, you'll earn 20% of every sale made through your unique promo code. We'll be in touch within 48 hours.`, ``, `— The GamaJump Team`, `gamajump.online`].join('\n')
      })
    });
    const confirmBody = await confirmRes.text();
    console.log('[refer] confirm email status:', confirmRes.status, '| body:', confirmBody);
  } catch (emailErr) {
    console.error('[refer] confirm email failed:', emailErr.message);
  }

  console.log('[refer] done — returning ok:true');
  return res.status(200).json({ ok: true });
}

// ── LEADERBOARD HEALTH CHECK ──────────────────────────────────────────────────
async function handleLeaderboardHealth(res) {
  const sql = getDb();

  try {
    // Check that a unique constraint/index covering (email, week_number, year) exists
    const constraints = await sql`
      SELECT
        c.conname        AS constraint_name,
        c.contype        AS constraint_type,
        array_agg(a.attname ORDER BY x.n) AS columns
      FROM pg_constraint c
      JOIN pg_class t      ON t.oid = c.conrelid
      JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS x(attnum, n) ON true
      JOIN pg_attribute a  ON a.attrelid = t.oid AND a.attnum = x.attnum
      WHERE t.relname = 'leaderboard_entries'
        AND c.contype IN ('u', 'p')
      GROUP BY c.conname, c.contype
    `;

    const target = constraints.find(c =>
      c.columns.includes('email') &&
      c.columns.includes('week_number') &&
      c.columns.includes('year') &&
      c.columns.length === 3
    );

    // Also check total row count for current week
    const { getISOWeekAndYear } = require('./utils');
    const { week, year } = getISOWeekAndYear(new Date());
    const countRows = await sql`
      SELECT COUNT(*)::int AS cnt
      FROM leaderboard_entries
      WHERE week_number = ${week} AND year = ${year}
    `;

    // Check score_log table exists
    const logTableRows = await sql`
      SELECT to_regclass('public.score_log') AS exists
    `;
    const scoreLogExists = !!logTableRows[0].exists;

    const status = {
      ok:                    !!target,
      constraint_found:      !!target,
      constraint_name:       target ? target.constraint_name : null,
      constraint_columns:    target ? target.columns : null,
      all_constraints:       constraints.map(c => ({ name: c.conname, columns: c.columns })),
      current_week_entries:  countRows[0].cnt,
      current_week:          week,
      current_year:          year,
      score_log_table:       scoreLogExists
    };

    console.log('[admin/leaderboard-health]', JSON.stringify(status));
    return res.status(200).json(status);

  } catch (err) {
    console.error('[admin/leaderboard-health] error:', err.message, '| detail:', err.detail);
    return res.status(500).json({ ok: false, error: err.message, detail: err.detail || null });
  }
}

// ── MAIN HANDLER ──────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  console.log('[admin] request — method:', req.method, '| action:', req.query.action);

  // Public actions — no auth required
  if (req.query.action === 'refer') return await handleRefer(req, res);

  if (!isAuthorised(req)) return res.status(403).json({ error: 'Forbidden' });

  try {
    const action = req.query.action;
    if (action === 'setup')               return await handleSetup(res);
    if (action === 'freeze')              return await handleFreeze(res);
    if (action === 'reset')               return await handleReset(res);
    if (action === 'promo-stats')         return await handlePromoStats(res);
    if (action === 'promo-monthly')       return await handlePromoMonthly(req, res);
    if (action === 'promo-monthly-email') return await handlePromoMonthlyEmail(res);
    if (action === 'leaderboard-health')  return await handleLeaderboardHealth(res);
    return res.status(400).json({ error: 'Unknown action. Use: setup, freeze, reset, promo-stats, promo-monthly, promo-monthly-email, leaderboard-health' });
  } catch (err) {
    console.error('admin error:', err);
    return res.status(500).json({ error: err.message });
  }
};
