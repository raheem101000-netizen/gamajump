// api/start-try.js
// Validates game token via Stripe metadata and begins a try

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { gameToken, preGameMouseEvents } = req.body;

    if (!gameToken) {
      return res.status(400).json({ error: 'Missing game token' });
    }

    // Find the Stripe session with this game token
    const stripeSession = await findSessionByToken(gameToken);

    if (!stripeSession) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }

    const triesRemaining = parseInt(stripeSession.metadata.triesRemaining || '0');

    if (triesRemaining <= 0) {
      return res.status(403).json({ error: 'No tries remaining' });
    }

    // Deduct one try
    const newTries = triesRemaining - 1;
    await stripe.checkout.sessions.update(stripeSession.id, {
      metadata: {
        ...stripeSession.metadata,
        triesRemaining: String(newTries)
      }
    });

    // Basic bot detection on pre-game mouse events
    const humanScore = analyzePreGameMouse(preGameMouseEvents || []);

    return res.status(200).json({
      ok: true,
      triesRemaining: newTries,
      humanScore
    });

  } catch (err) {
    console.error('start-try error:', err);
    return res.status(500).json({ error: 'Failed to start try' });
  }
};

// Search recent Stripe sessions for matching game token
async function findSessionByToken(gameToken) {
  try {
    const sessions = await stripe.checkout.sessions.list({ limit: 50 });
    for (const session of sessions.data) {
      if (session.metadata && session.metadata.gameToken === gameToken) {
        return session;
      }
    }
    return null;
  } catch (err) {
    console.error('findSessionByToken error:', err);
    return null;
  }
}

function analyzePreGameMouse(events) {
  if (!events || events.length < 3) return 50;
  let score = 50;
  const gaps = [];
  for (let i = 1; i < events.length; i++) {
    gaps.push(events[i].timestamp - events[i-1].timestamp);
  }
  const avg = gaps.reduce((a,b) => a+b, 0) / gaps.length;
  const variance = gaps.reduce((a,b) => a + Math.pow(b - avg, 2), 0) / gaps.length;
  if (variance > 100) score += 20;
  if (events.length > 10) score += 10;
  return Math.min(score, 100);
}
