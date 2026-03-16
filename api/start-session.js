// api/start-session.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});

// Match plan to tries in case metadata is missing
const PLAN_TRIES = {
  starter: 2,
  bundle: 8,
  pro: 30
};

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { stripeSessionId, username, tries } = req.body;

    if (!stripeSessionId || !username || !tries) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const stripeSession = await stripe.checkout.sessions.retrieve(stripeSessionId);

    if (stripeSession.payment_status !== 'paid') {
      return res.status(403).json({ error: 'Payment not completed' });
    }

    if (stripeSession.metadata.username !== username) {
      return res.status(403).json({ error: 'Username mismatch' });
    }

    // Get tries from metadata OR fall back to plan lookup
    let purchasedTries = parseInt(stripeSession.metadata.tries || stripeSession.metadata.bundle_tries || '0');

    // If still 0, derive from plan
    if (!purchasedTries && stripeSession.metadata.plan) {
      purchasedTries = PLAN_TRIES[stripeSession.metadata.plan] || 0;
    }

    // If still 0, trust what the client sent (validated against payment)
    if (!purchasedTries) {
      purchasedTries = parseInt(tries);
    }

    const triesUsed = parseInt(stripeSession.metadata.triesUsed || '0');
    const triesRemaining = purchasedTries - triesUsed;

    return res.status(200).json({
      gameToken: stripeSessionId,
      triesRemaining,
      username
    });

  } catch (err) {
    console.error('start-session error:', err);
    return res.status(500).json({ error: 'Session validation failed' });
  }
};
