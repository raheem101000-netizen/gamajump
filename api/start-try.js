// api/start-try.js
// Called each time player starts a new attempt
// Initialises a fresh try object and returns confirmation

const { activeSessions } = require('./start-session');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { gameToken, preGameMouseEvents } = req.body;

    if (!gameToken) {
      return res.status(400).json({ error: 'Missing gameToken' });
    }

    const session = activeSessions.get(gameToken);
    if (!session) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }

    if (session.triesRemaining <= 0) {
      return res.status(403).json({ error: 'No tries remaining' });
    }

    // Analyse pre-game mouse behaviour for bot detection
    let preGameHumanScore = 100;
    if (preGameMouseEvents && preGameMouseEvents.length > 0) {
      preGameHumanScore = analysePreGameBehaviour(preGameMouseEvents);
    }

    // Initialise fresh try
    session.currentTry = {
      tryNumber: (session.tryHistory || []).length + 1,
      startedAt: Date.now(),
      endedAt: null,
      status: 'IN_PROGRESS',
      flaps: [],
      flapIntervals: [],
      pipesPassed: [],
      roundsComplete: 0,
      roundTimestamps: [Date.now()], // first entry = try start
      serverScore: 0,
      flags: [],
      humanScore: null,
      preGameHumanScore
    };

    // Flag suspicious pre-game behaviour
    if (preGameHumanScore < 40) {
      session.currentTry.flags.push({
        reason: 'SUSPICIOUS_PREGAME_BEHAVIOUR',
        details: { preGameHumanScore },
        severity: 'WARNING',
        timestamp: Date.now()
      });
    }

    return res.status(200).json({
      ok: true,
      tryNumber: session.currentTry.tryNumber,
      triesRemaining: session.triesRemaining,
      message: 'Try started. Good luck!'
    });

  } catch (err) {
    console.error('Start try error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
};

// ─── PRE-GAME BEHAVIOUR ANALYSIS ──────────────────────────────────────────
function analysePreGameBehaviour(mouseEvents) {
  let score = 100;

  if (mouseEvents.length < 3) {
    // Bot goes straight to start button — almost no mouse movement
    score -= 40;
    return score;
  }

  // Check for straight-line movement (bots move in straight lines)
  const movements = mouseEvents.slice(0, -1).map((e, i) => ({
    dx: mouseEvents[i + 1].x - e.x,
    dy: mouseEvents[i + 1].y - e.y
  }));

  const angles = movements.map(m => Math.atan2(m.dy, m.dx));
  const angleVariance = angles.reduce((sum, a, i) => {
    if (i === 0) return sum;
    return sum + Math.abs(a - angles[i - 1]);
  }, 0) / angles.length;

  if (angleVariance < 0.05) {
    score -= 30; // suspiciously straight movement
  }

  // Check time spent on page before clicking play
  const timeOnPage = mouseEvents[mouseEvents.length - 1].timestamp - mouseEvents[0].timestamp;
  if (timeOnPage < 500) {
    score -= 20; // clicked play almost instantly
  }

  return Math.max(0, score);
}
