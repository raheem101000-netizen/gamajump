// api/start-try.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});

const { activeSessions } = require('./start-session');

const PLAN_TRIES = { starter: 4, bundle: 15, pro: 40 };

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { gameToken } = req.body;
    if (!gameToken) return res.status(400).json({ error: 'Missing game token' });

    // gameToken IS the Stripe checkout session ID
    const stripeSession = await stripe.checkout.sessions.retrieve(gameToken);

    if (!stripeSession || stripeSession.payment_status !== 'paid') {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }

    // Get purchased tries — multiple fallbacks
    let purchasedTries = parseInt(stripeSession.metadata.tries || stripeSession.metadata.bundle_tries || '0');
    if (!purchasedTries && stripeSession.metadata.plan) {
      purchasedTries = PLAN_TRIES[stripeSession.metadata.plan] || 0;
    }
    if (!purchasedTries) purchasedTries = 4; // absolute fallback

    // Get tries used — stored in payment intent metadata if available
    let triesUsed = 0;
    try {
      if (stripeSession.payment_intent) {
        const pi = await stripe.paymentIntents.retrieve(stripeSession.payment_intent);
        triesUsed = parseInt(pi.metadata.triesUsed || '0');
      }
    } catch(e) {}

    const triesRemaining = purchasedTries - triesUsed;

    if (triesRemaining <= 0) {
      return res.status(403).json({ error: 'No tries remaining' });
    }

    // Increment triesUsed in Stripe metadata
    try {
      if (stripeSession.payment_intent) {
        await stripe.paymentIntents.update(stripeSession.payment_intent, {
          metadata: {
            triesUsed: String(triesUsed + 1),
            purchasedTries: String(purchasedTries),
            username: stripeSession.metadata.username || ''
          }
        });
      }
    } catch(e) {
      console.log('Could not update tries metadata:', e.message);
    }

    // Initialise a fresh try on the in-memory session so game-event.js can track it
    const session = activeSessions.get(gameToken);
    if (session) {
      session.currentTry = {
        flaps:          [],
        flapIntervals:  [],
        pipesPassed:    [],
        serverScore:    0,
        roundsComplete: 0,
        roundTimestamps:[],
        flags:          [],
        status:         'ACTIVE',
        startedAt:      Date.now()
      };
      session.triesRemaining = triesRemaining - 1;
    } else {
      // Session not in Map yet (e.g. page refreshed mid-session) — log and continue.
      // The player can still play; anti-cheat tracking will be unavailable for this try.
      console.warn('[start-try] session not found in activeSessions for token:', gameToken);
    }

    return res.status(200).json({
      ok: true,
      triesRemaining: triesRemaining - 1
    });

  } catch (err) {
    console.error('start-try error:', err);
    return res.status(500).json({ error: 'Failed to start try' });
  }
};
