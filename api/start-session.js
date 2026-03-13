// api/start-session.js
// Called when the game page loads after successful payment
// Validates the Stripe session and issues a game token

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { v4: uuidv4 } = require('uuid');

// In-memory store (use Redis/KV in production for persistence)
// Vercel KV or Upstash Redis recommended for production
const activeSessions = new Map();

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { stripeSessionId, username, tries } = req.body;

    if (!stripeSessionId || !username || !tries) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Verify payment with Stripe
    const stripeSession = await stripe.checkout.sessions.retrieve(stripeSessionId);

    if (stripeSession.payment_status !== 'paid') {
      return res.status(402).json({ error: 'Payment not completed' });
    }

    // Verify username matches what was paid for
    if (stripeSession.metadata.username !== username) {
      return res.status(403).json({ error: 'Username mismatch' });
    }

    // Verify tries matches the plan paid for (prevent tampering)
    const paidTries = parseInt(stripeSession.metadata.tries);
    if (paidTries !== parseInt(tries)) {
      return res.status(403).json({ error: 'Tries mismatch' });
    }

    // Check this Stripe session hasn't already been used
    const existingSession = [...activeSessions.values()].find(
      s => s.stripeSessionId === stripeSessionId
    );
    if (existingSession) {
      return res.status(409).json({ error: 'Session already used' });
    }

    // Generate a secure game token
    const gameToken = uuidv4() + '-' + uuidv4();
    const sessionData = {
      gameToken,
      stripeSessionId,
      username,
      triesRemaining: paidTries,
      triesTotal: paidTries,
      createdAt: Date.now(),
      currentTry: null,
      wins: 0,
      paymentIntentId: stripeSession.payment_intent
    };

    activeSessions.set(gameToken, sessionData);

    // Export for use by other API functions
    module.exports.activeSessions = activeSessions;

    return res.status(200).json({
      gameToken,
      username,
      triesRemaining: paidTries,
      message: 'Session validated. Good luck!'
    });

  } catch (err) {
    console.error('Session start error:', err);
    return res.status(500).json({ error: 'Failed to start session' });
  }
};

// Export sessions map so other functions can access it
module.exports.activeSessions = activeSessions;
