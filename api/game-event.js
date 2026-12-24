// api/game-event.js
const Pusher = require('pusher');

const pusher = new Pusher({
  appId: process.env.PUSHER_APP_ID,
  key: process.env.PUSHER_KEY,
  secret: process.env.PUSHER_SECRET,
  cluster: process.env.PUSHER_CLUSTER,
  useTLS: true
});

// Sessions, tries and events are kept in the database (see _game-store.js): on Vercel
// each api/ file is a separate function, so memory is not shared with start-try.js.
// The anti-cheat rules are in _game-store.js too.
const store = require('./_game-store');
const { getDb } = require('./db');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── WIN CODE GENERATOR ────────────────────────────────────────────────────
function generateWinCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no O/0/1/I to avoid confusion
  const segment = () => Array.from({length: 4}, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `WIN-${segment()}-${segment()}`;
}

// ── SEND WIN NOTIFICATION EMAIL ───────────────────────────────────────────
async function sendWinNotification(winData) {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'All Or Nothing <onboarding@resend.dev>',
        to: process.env.OWNER_EMAIL,
        subject: `🏆 NEW WINNER — Action Required`,
        html: `
          <div style="font-family:monospace;background:#060d1f;color:#00e676;padding:32px;max-width:500px;">
            <h1 style="color:#ffd700;font-size:24px;">🏆 NEW WINNER</h1>
            <hr style="border-color:#00e676;opacity:0.2;"/>
            <table style="width:100%;margin:20px 0;">
              <tr><td style="color:#546e7a;padding:6px 0;">Username</td><td style="color:#fff;">${winData.username}</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Email</td><td style="color:#fff;">${winData.email}</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Win Code</td><td style="color:#ffd700;font-size:18px;font-weight:bold;">${winData.winCode}</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Bundle</td><td style="color:#fff;">${winData.bundle}</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Amount Paid</td><td style="color:#fff;">${winData.amountPaid}</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Rounds Passed</td><td style="color:#fff;">8 / 8</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Pipes Passed</td><td style="color:#fff;">${winData.serverScore} / 80</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Human Score</td><td style="color:#fff;">${winData.humanScore} / 100</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Anti-cheat</td><td style="color:#00e676;font-weight:bold;">PASS</td></tr>
              <tr><td style="color:#546e7a;padding:6px 0;">Time</td><td style="color:#fff;">${new Date(winData.timestamp).toLocaleString('en-GB')}</td></tr>
            </table>
            <hr style="border-color:#00e676;opacity:0.2;"/>
            <p style="color:#546e7a;font-size:12px;">
              The player will contact you quoting their win code: <strong style="color:#ffd700;">${winData.winCode}</strong><br/>
              Verify the code matches before sending payout to their email: <strong style="color:#fff;">${winData.email}</strong>
            </p>
          </div>
        `
      })
    });
    if (!response.ok) console.error('Email send failed:', await response.text());
    else console.log('Win notification email sent');
  } catch(e) {
    console.error('Email error:', e);
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { gameToken, eventType, data } = req.body || {};
    if (!gameToken || !eventType || !data) return res.status(400).json({ error: 'Missing fields' });

    switch (eventType) {

      case 'FLAP':
      case 'PIPE_PASSED':
      case 'ROUND_COMPLETE': {
        const result = await store.addEvent(gameToken, eventType, data);
        if (result === 'no-session') return res.status(403).json({ error: 'Invalid or expired game token' });
        if (result === 'no-try') return res.status(400).json({ error: 'No active try.' });
        return res.status(200).json({ ok: true });
      }

      case 'GAME_OVER': {
        const session = await store.getSession(gameToken);
        if (!session) return res.status(403).json({ error: 'Invalid or expired game token' });
        const ended = await store.endTry(gameToken, data.timestamp);
        if (!ended) return res.status(400).json({ error: 'No active try.' });
        const result = await store.evaluateTry(ended.id);
        return res.status(200).json({ result: 'DIED', triesRemaining: session.tries_remaining, serverScore: result.serverScore });
      }

      case 'GAME_WIN': {
        const session = await store.getSession(gameToken);
        if (!session) return res.status(403).json({ error: 'Invalid or expired game token' });
        const currentTry = await store.getActiveTry(gameToken);
        if (!currentTry) return res.status(400).json({ error: 'No active try.' });

        // The browser sends the last round's event just before the win: give it a moment to arrive
        let result = await store.evaluateTry(currentTry.id);
        for (let i = 0; i < 4 && result.roundsComplete < 8; i++) {
          await sleep(500);
          result = await store.evaluateTry(currentTry.id);
        }

        if (result.roundsComplete < 8) {
          await store.addFlag(currentTry.id, 'FALSE_WIN_CLAIM', { serverRounds: result.roundsComplete });
          console.warn(`[ANTICHEAT] CRITICAL — ${session.username}: FALSE_WIN_CLAIM`, { serverRounds: result.roundsComplete });
          return res.status(403).json({ error: 'Win not verified', serverRounds: result.roundsComplete });
        }

        const sql = getDb();

        if (result.criticalFlags.length > 0) {
          await sql`UPDATE game_tries SET status = 'FLAGGED_WIN', ended_at = NOW() WHERE id = ${currentTry.id} AND status = 'ACTIVE'`;
          return res.status(403).json({ error: 'Session flagged for suspicious activity', flags: result.criticalFlags });
        }

        const humanScore = result.humanScore;
        if (humanScore < 50) {
          await sql`UPDATE game_tries SET status = 'BOT_SUSPECTED', ended_at = NOW() WHERE id = ${currentTry.id} AND status = 'ACTIVE'`;
          return res.status(403).json({ error: 'Session flagged as likely automated', humanScore });
        }

        // ── GENERATE WIN CODE ──────────────────────────────────────────
        const winCode = generateWinCode();
        const now = Date.now();

        // WIN CONFIRMED (once per try)
        const won = await sql`
          UPDATE game_tries SET status = 'WIN', ended_at = NOW(), win_code = ${winCode}
          WHERE id = ${currentTry.id} AND status = 'ACTIVE'
          RETURNING id
        `;
        if (!won.length) return res.status(409).json({ error: 'This try has already ended' });
        await sql`UPDATE game_sessions SET wins = wins + 1, updated_at = NOW() WHERE game_token = ${gameToken}`;

        // ── SEND NOTIFICATION EMAIL TO OWNER ──────────────────────────
        await sendWinNotification({
          username: session.username,
          email: session.email || 'unknown',
          winCode,
          bundle: session.bundle || 'unknown',
          amountPaid: session.amount_paid || 'unknown',
          serverScore: result.serverScore,
          humanScore,
          timestamp: now
        });

        // ── NOTIFY VIA PUSHER ─────────────────────────────────────────
        await pusher.trigger('tournament-admin', 'winner', {
          username: session.username,
          winCode,
          humanScore,
          timestamp: now
        });

        return res.status(200).json({
          result: 'WIN_CONFIRMED',
          winCode,
          serverScore: result.serverScore,
          humanScore,
          message: 'Your win has been verified!'
        });
      }

      default:
        return res.status(400).json({ error: 'Unknown event type' });
    }

  } catch (err) {
    console.error('Game event error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
};
