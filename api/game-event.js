// api/game-event.js
const Pusher = require('pusher');

const pusher = new Pusher({
  appId: process.env.PUSHER_APP_ID,
  key: process.env.PUSHER_KEY,
  secret: process.env.PUSHER_SECRET,
  cluster: process.env.PUSHER_CLUSTER,
  useTLS: true
});

const { activeSessions } = require('./start-session');

const GRAVITY = 0.25;
const JUMP_VELOCITY = -4.6;
const FRAME_RATE = 60;
const PIPE_SPEED = 2;
const PIPE_INTERVAL_MS = 1400;
const MIN_PIPE_INTERVAL_MS = 1100;
const MAX_PIPE_INTERVAL_MS = 1700;
const MIN_FLAP_INTERVAL_MS = 80;
const MAX_FLAP_INTERVAL_MS = 3000;
const MIN_REACTION_VARIANCE_MS = 15;
const PERFECT_PLAY_THRESHOLD = 30;
const IDENTICAL_FLAP_THRESHOLD = 5;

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
    const { gameToken, eventType, data } = req.body;
    if (!gameToken || !eventType || !data) return res.status(400).json({ error: 'Missing fields' });

    const session = activeSessions.get(gameToken);
    if (!session) return res.status(403).json({ error: 'Invalid or expired game token' });

    if (!session.currentTry) return res.status(400).json({ error: 'No active try.' });

    const currentTry = session.currentTry;
    const now = Date.now();

    switch (eventType) {

      case 'FLAP': {
        const { timestamp, birdY, velocity } = data;
        const flaps = currentTry.flaps;
        if (flaps.length > 0) {
          const lastFlap = flaps[flaps.length - 1];
          const interval = timestamp - lastFlap.timestamp;
          if (interval < MIN_FLAP_INTERVAL_MS) flagSession(session, 'INHUMAN_FLAP_SPEED', { interval });
          currentTry.flapIntervals.push(interval);
          if (currentTry.flapIntervals.length >= IDENTICAL_FLAP_THRESHOLD) {
            const recent = currentTry.flapIntervals.slice(-IDENTICAL_FLAP_THRESHOLD);
            const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
            const variance = recent.reduce((a, b) => a + Math.abs(b - avg), 0) / recent.length;
            if (variance < MIN_REACTION_VARIANCE_MS) flagSession(session, 'BOT_DETECTED_CONSISTENT_TIMING', { variance, avg });
          }
        }
        if (Math.abs(velocity - JUMP_VELOCITY) > 1.5) flagSession(session, 'PHYSICS_MANIPULATION_VELOCITY', { reported: velocity, expected: JUMP_VELOCITY });
        flaps.push({ timestamp, birdY, velocity });
        break;
      }

      case 'PIPE_PASSED': {
        const { timestamp, pipeIndex, birdY, roundNumber } = data;
        const pipes = currentTry.pipesPassed;
        if (pipes.length > 0) {
          const lastPipe = pipes[pipes.length - 1];
          const interval = timestamp - lastPipe.timestamp;
          if (interval < MIN_PIPE_INTERVAL_MS || interval > MAX_PIPE_INTERVAL_MS) flagSession(session, 'IMPOSSIBLE_PIPE_TIMING', { interval });
        }
        const expectedIndex = pipes.length;
        if (pipeIndex !== expectedIndex) flagSession(session, 'PIPE_INDEX_MANIPULATION', { reported: pipeIndex, expected: expectedIndex });
        pipes.push({ timestamp, pipeIndex, birdY, roundNumber });
        currentTry.serverScore = pipes.length;
        break;
      }

      case 'ROUND_COMPLETE': {
        const { roundNumber, timestamp } = data;
        if (roundNumber !== currentTry.roundsComplete + 1) flagSession(session, 'ROUND_SKIP_DETECTED', { reported: roundNumber, expected: currentTry.roundsComplete + 1 });
        currentTry.roundsComplete = roundNumber;
        currentTry.roundTimestamps.push(timestamp);
        if (currentTry.roundTimestamps.length >= 2) {
          const roundDuration = timestamp - currentTry.roundTimestamps[currentTry.roundTimestamps.length - 2];
          if (roundDuration < 5000) flagSession(session, 'ROUND_TOO_FAST', { duration: roundDuration, round: roundNumber });
        }
        break;
      }

      case 'GAME_OVER': {
        currentTry.status = 'FAILED';
        currentTry.endedAt = now;
        session.triesRemaining = Math.max(0, session.triesRemaining - 1);
        session.currentTry = null;
        session.tryHistory = session.tryHistory || [];
        session.tryHistory.push(currentTry);
        return res.status(200).json({ result: 'DIED', triesRemaining: session.triesRemaining, serverScore: currentTry.serverScore, flags: currentTry.flags });
      }

      case 'GAME_WIN': {
        if (currentTry.roundsComplete < 8) {
          flagSession(session, 'FALSE_WIN_CLAIM', { serverRounds: currentTry.roundsComplete });
          return res.status(403).json({ error: 'Win not verified', serverRounds: currentTry.roundsComplete });
        }

        const criticalFlags = currentTry.flags.filter(f => f.severity === 'CRITICAL');
        if (criticalFlags.length > 0) {
          currentTry.status = 'FLAGGED_WIN';
          return res.status(403).json({ error: 'Session flagged for suspicious activity', flags: criticalFlags });
        }

        const humanScore = calculateHumanScore(currentTry);
        currentTry.humanScore = humanScore;

        if (humanScore < 50) {
          currentTry.status = 'BOT_SUSPECTED';
          return res.status(403).json({ error: 'Session flagged as likely automated', humanScore });
        }

        // ── GENERATE WIN CODE ──────────────────────────────────────────
        const winCode = generateWinCode();

        // WIN CONFIRMED
        currentTry.status = 'WIN';
        currentTry.endedAt = now;
        currentTry.winCode = winCode;
        session.wins += 1;
        session.currentTry = null;
        session.tryHistory = session.tryHistory || [];
        session.tryHistory.push(currentTry);

        // ── SEND NOTIFICATION EMAIL TO OWNER ──────────────────────────
        await sendWinNotification({
          username: session.username,
          email: session.email || 'unknown',
          winCode,
          bundle: session.bundle || 'unknown',
          amountPaid: session.amountPaid || 'unknown',
          serverScore: currentTry.serverScore,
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
          serverScore: currentTry.serverScore,
          humanScore,
          message: 'Your win has been verified!'
        });
      }

      default:
        return res.status(400).json({ error: 'Unknown event type' });
    }

    return res.status(200).json({ ok: true, serverScore: currentTry.serverScore });

  } catch (err) {
    console.error('Game event error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
};

function flagSession(session, reason, details) {
  if (!session.currentTry) return;
  const severity = getCriticalFlags().includes(reason) ? 'CRITICAL' : 'WARNING';
  session.currentTry.flags = session.currentTry.flags || [];
  session.currentTry.flags.push({ reason, details, severity, timestamp: Date.now() });
  console.warn(`[ANTICHEAT] ${severity} — ${session.username}: ${reason}`, details);
}

function getCriticalFlags() {
  return ['PHYSICS_MANIPULATION_VELOCITY','BOT_DETECTED_CONSISTENT_TIMING','ROUND_SKIP_DETECTED','FALSE_WIN_CLAIM','PIPE_INDEX_MANIPULATION','INHUMAN_FLAP_SPEED'];
}

function calculateHumanScore(tryData) {
  let score = 100;
  const flags = tryData.flags || [];
  flags.forEach(flag => {
    if (flag.severity === 'CRITICAL') score -= 40;
    if (flag.severity === 'WARNING') score -= 10;
  });
  if (tryData.flapIntervals && tryData.flapIntervals.length > 10) {
    const intervals = tryData.flapIntervals;
    const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((a, b) => a + Math.abs(b - avg), 0) / intervals.length;
    if (variance > 50) score = Math.min(100, score + 5);
    if (variance < 20) score -= 20;
  }
  return Math.max(0, Math.min(100, score));
}
