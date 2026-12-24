// api/start-session.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});

const store = require('./_game-store');
const { isAccessCode } = require('./_promo');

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

  // Free leaderboard play with an access code: POST { action: 'promo', code, username, email }
  if (req.body && req.body.action === 'promo') return startPromoSession(req, res);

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

    // Save the session in the database, where start-try, game-event and leaderboard can read it.
    // A database error does not stop a paid player from playing (start-try saves it again).
    try {
      await store.saveStripeSession(stripeSession, triesRemaining);
    } catch (dbErr) {
      console.error('start-session: could not save session:', dbErr.message);
    }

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

async function startPromoSession(req, res) {
  const { code, username, email } = req.body;
  if (!isAccessCode(String(code || '').slice(0, 50))) {
    return res.status(403).json({ error: 'Invalid code' });
  }
  const cleanName  = String(username || '').trim();
  const cleanEmail = String(email || '').trim();
  if (cleanName.length < 2 || cleanName.length > 16) {
    return res.status(400).json({ error: 'Please enter a username (2 to 16 characters)' });
  }
  if (!cleanEmail.includes('@') || cleanEmail.length > 255) {
    return res.status(400).json({ error: 'Please enter a valid email address' });
  }
  try {
    const gameToken = await store.createPromoSession(cleanName, cleanEmail);
    return res.status(200).json({ gameToken, username: cleanName });
  } catch (err) {
    console.error('start-session promo error:', err.message);
    return res.status(500).json({ error: 'Could not start the session. Please try again.' });
  }
}

module.exports = handler;
