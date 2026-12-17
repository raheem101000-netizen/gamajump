// api/start-session.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});

// Shared in-memory session store — imported by game-event.js and start-try.js
const activeSessions = new Map();

// Remove sessions older than 7 days to prevent memory leaks
function pruneOldSessions() {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  for (const [token, session] of activeSessions) {
    if (session.createdAt < cutoff) activeSessions.delete(token);
  }
}

// Match plan to tries in case metadata is missing
const PLAN_TRIES = {
  starter: 4,
  bundle:  15,
  pro:     40
};

async function handler(req, res) {
  // The support address the game page shows on errors (from OWNER_EMAIL, not the code).
  if (req.method === 'GET' && req.query && req.query.support !== undefined) {
    return res.status(200).json({ supportEmail: process.env.OWNER_EMAIL || '' });
  }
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

    // Upsert session in the shared Map — preserve tryHistory on refresh
    const existing = activeSessions.get(stripeSessionId);
    if (existing) {
      existing.triesRemaining = triesRemaining;
    } else {
      activeSessions.set(stripeSessionId, {
        gameToken:      stripeSessionId,
        username,
        email:          stripeSession.customer_email || stripeSession.customer_details?.email || '',
        bundle:         stripeSession.metadata.bundle_id || stripeSession.metadata.plan || 'unknown',
        amountPaid:     stripeSession.amount_total ? '$' + (stripeSession.amount_total / 100).toFixed(2) : 'unknown',
        triesRemaining,
        wins:           0,
        currentTry:     null,
        tryHistory:     [],
        createdAt:      Date.now()
      });
    }

    pruneOldSessions();

    return res.status(200).json({
      gameToken: stripeSessionId,
      triesRemaining,
      username
    });

  } catch (err) {
    console.error('start-session error:', err);
    return res.status(500).json({ error: 'Session validation failed' });
  }
}

module.exports = handler;
module.exports.activeSessions = activeSessions;
