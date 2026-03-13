// api/game-event.js
// Core anti-cheat engine — receives real-time game events and validates them
// Every flap, every pipe passed, every position update is validated here

const Pusher = require('pusher');

const pusher = new Pusher({
  appId: process.env.PUSHER_APP_ID,
  key: process.env.PUSHER_KEY,
  secret: process.env.PUSHER_SECRET,
  cluster: process.env.PUSHER_CLUSTER,
  useTLS: true
});

// Import shared session store
const { activeSessions } = require('./start-session');

// ─── PHYSICS CONSTANTS (must match your game exactly) ─────────────────────
const GRAVITY = 0.25;          // px per frame²
const JUMP_VELOCITY = -4.6;    // px per frame
const FRAME_RATE = 60;         // fps
const PIPE_SPEED = 2;          // px per frame (approximate)
const PIPE_INTERVAL_MS = 1400; // ms between pipes
const MIN_PIPE_INTERVAL_MS = 1100; // allow some tolerance
const MAX_PIPE_INTERVAL_MS = 1700;
const MIN_FLAP_INTERVAL_MS = 80;   // humanly impossible to flap faster
const MAX_FLAP_INTERVAL_MS = 3000; // if no flap for 3s bird would be dead

// ─── BOT DETECTION THRESHOLDS ─────────────────────────────────────────────
const MIN_REACTION_VARIANCE_MS = 15; // humans vary by at least 15ms
const PERFECT_PLAY_THRESHOLD = 30;   // flag if 30+ pipes with zero near-misses
const IDENTICAL_FLAP_THRESHOLD = 5;  // flag if 5+ flaps at identical intervals

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { gameToken, eventType, data, signature } = req.body;

    if (!gameToken || !eventType || !data) {
      return res.status(400).json({ error: 'Missing fields' });
    }

    // Validate game token
    const session = activeSessions.get(gameToken);
    if (!session) {
      return res.status(403).json({ error: 'Invalid or expired game token' });
    }

    // Get or create current try data
    if (!session.currentTry) {
      return res.status(400).json({ error: 'No active try. Call /api/start-try first.' });
    }

    const currentTry = session.currentTry;
    const now = Date.now();

    // ─── PROCESS EVENT BY TYPE ─────────────────────────────────────────────
    switch (eventType) {

      case 'FLAP': {
        const { timestamp, birdY, velocity } = data;
        const flaps = currentTry.flaps;

        // Check flap timing against previous flap
        if (flaps.length > 0) {
          const lastFlap = flaps[flaps.length - 1];
          const interval = timestamp - lastFlap.timestamp;

          // Too fast to be human
          if (interval < MIN_FLAP_INTERVAL_MS) {
            flagSession(session, 'INHUMAN_FLAP_SPEED', { interval });
          }

          // Track intervals for bot detection
          currentTry.flapIntervals.push(interval);

          // Check for robotic consistency (identical intervals = bot)
          if (currentTry.flapIntervals.length >= IDENTICAL_FLAP_THRESHOLD) {
            const recent = currentTry.flapIntervals.slice(-IDENTICAL_FLAP_THRESHOLD);
            const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
            const variance = recent.reduce((a, b) => a + Math.abs(b - avg), 0) / recent.length;
            if (variance < MIN_REACTION_VARIANCE_MS) {
              flagSession(session, 'BOT_DETECTED_CONSISTENT_TIMING', { variance, avg });
            }
          }
        }

        // Validate bird physics (velocity should be ~JUMP_VELOCITY on flap)
        if (Math.abs(velocity - JUMP_VELOCITY) > 1.5) {
          flagSession(session, 'PHYSICS_MANIPULATION_VELOCITY', { reported: velocity, expected: JUMP_VELOCITY });
        }

        flaps.push({ timestamp, birdY, velocity });
        break;
      }

      case 'PIPE_PASSED': {
        const { timestamp, pipeIndex, birdY, roundNumber } = data;
        const pipes = currentTry.pipesPassed;

        // Validate pipe timing
        if (pipes.length > 0) {
          const lastPipe = pipes[pipes.length - 1];
          const interval = timestamp - lastPipe.timestamp;
          if (interval < MIN_PIPE_INTERVAL_MS || interval > MAX_PIPE_INTERVAL_MS) {
            flagSession(session, 'IMPOSSIBLE_PIPE_TIMING', { interval });
          }
        }

        // Validate pipe index is sequential
        const expectedIndex = pipes.length;
        if (pipeIndex !== expectedIndex) {
          flagSession(session, 'PIPE_INDEX_MANIPULATION', { reported: pipeIndex, expected: expectedIndex });
        }

        pipes.push({ timestamp, pipeIndex, birdY, roundNumber });
        currentTry.serverScore = pipes.length;
        break;
      }

      case 'ROUND_COMPLETE': {
        const { roundNumber, timestamp } = data;

        // Validate round number is sequential
        if (roundNumber !== currentTry.roundsComplete + 1) {
          flagSession(session, 'ROUND_SKIP_DETECTED', { reported: roundNumber, expected: currentTry.roundsComplete + 1 });
        }

        currentTry.roundsComplete = roundNumber;
        currentTry.roundTimestamps.push(timestamp);

        // Validate round duration is plausible
        if (currentTry.roundTimestamps.length >= 2) {
          const roundDuration = timestamp - currentTry.roundTimestamps[currentTry.roundTimestamps.length - 2];
          if (roundDuration < 5000) { // round can't complete in under 5 seconds
            flagSession(session, 'ROUND_TOO_FAST', { duration: roundDuration, round: roundNumber });
          }
        }
        break;
      }

      case 'GAME_OVER': {
        // Player died — consume one try
        currentTry.status = 'FAILED';
        currentTry.endedAt = now;
        session.triesRemaining = Math.max(0, session.triesRemaining - 1);
        session.currentTry = null;

        // Archive the try
        session.tryHistory = session.tryHistory || [];
        session.tryHistory.push(currentTry);

        return res.status(200).json({
          result: 'DIED',
          triesRemaining: session.triesRemaining,
          serverScore: currentTry.serverScore,
          flags: currentTry.flags
        });
      }

      case 'GAME_WIN': {
        // Player claims to have won — verify server-side
        const { timestamp } = data;

        // Must have completed exactly 8 rounds server-side
        if (currentTry.roundsComplete < 8) {
          flagSession(session, 'FALSE_WIN_CLAIM', {
            serverRounds: currentTry.roundsComplete,
            claimed: 8
          });
          return res.status(403).json({
            error: 'Win not verified — server has not confirmed 8 rounds complete',
            serverRounds: currentTry.roundsComplete
          });
        }

        // Check for critical flags
        const criticalFlags = currentTry.flags.filter(f => f.severity === 'CRITICAL');
        if (criticalFlags.length > 0) {
          currentTry.status = 'FLAGGED_WIN';
          return res.status(403).json({
            error: 'Session flagged for suspicious activity',
            flags: criticalFlags
          });
        }

        // Calculate human score
        const humanScore = calculateHumanScore(currentTry);
        currentTry.humanScore = humanScore;

        if (humanScore < 50) {
          currentTry.status = 'BOT_SUSPECTED';
          return res.status(403).json({
            error: 'Session flagged as likely automated',
            humanScore
          });
        }

        // WIN CONFIRMED
        currentTry.status = 'WIN';
        currentTry.endedAt = now;
        session.wins += 1;
        session.currentTry = null;

        // Notify owner via Pusher
        await pusher.trigger('tournament-admin', 'winner', {
          username: session.username,
          serverScore: currentTry.serverScore,
          roundsComplete: currentTry.roundsComplete,
          humanScore,
          paymentIntentId: session.paymentIntentId,
          timestamp: now
        });

        // Archive the winning try
        session.tryHistory = session.tryHistory || [];
        session.tryHistory.push(currentTry);

        return res.status(200).json({
          result: 'WIN_CONFIRMED',
          serverScore: currentTry.serverScore,
          humanScore,
          message: 'Congratulations! Your win has been verified. Prize payment incoming.'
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

// ─── FLAG A SESSION ────────────────────────────────────────────────────────
function flagSession(session, reason, details) {
  if (!session.currentTry) return;
  const severity = getCriticalFlags().includes(reason) ? 'CRITICAL' : 'WARNING';
  session.currentTry.flags = session.currentTry.flags || [];
  session.currentTry.flags.push({ reason, details, severity, timestamp: Date.now() });
  console.warn(`[ANTICHEAT] ${severity} — ${session.username}: ${reason}`, details);
}

function getCriticalFlags() {
  return [
    'PHYSICS_MANIPULATION_VELOCITY',
    'BOT_DETECTED_CONSISTENT_TIMING',
    'ROUND_SKIP_DETECTED',
    'FALSE_WIN_CLAIM',
    'PIPE_INDEX_MANIPULATION',
    'INHUMAN_FLAP_SPEED'
  ];
}

// ─── HUMAN SCORE CALCULATOR ───────────────────────────────────────────────
function calculateHumanScore(tryData) {
  let score = 100;
  const flags = tryData.flags || [];

  // Deduct for each flag
  flags.forEach(flag => {
    if (flag.severity === 'CRITICAL') score -= 40;
    if (flag.severity === 'WARNING') score -= 10;
  });

  // Reward natural timing variance
  if (tryData.flapIntervals && tryData.flapIntervals.length > 10) {
    const intervals = tryData.flapIntervals;
    const avg = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((a, b) => a + Math.abs(b - avg), 0) / intervals.length;
    if (variance > 50) score = Math.min(100, score + 5); // natural variance bonus
    if (variance < 20) score -= 20; // suspiciously consistent
  }

  return Math.max(0, Math.min(100, score));
}
