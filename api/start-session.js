// api/start-session.js
// Validates Stripe payment and issues a game token stored in Stripe metadata

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});
const { v4: uuidv4 } = require('uuid');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { stripeSessionId, username, tries } = req.body;

    if (!stripeSessionId || !username || !tries) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Retrieve the Stripe checkout session
    const stripeSession = await stripe.checkout.sessions.retrieve(stripeSessionId);

    // Must be paid
    if (stripeSession.payment_status !== 'paid') {
      return res.status(403).json({ error: 'Payment not completed' });
    }

    // Validate username matches what was purchased
    if (stripeSession.metadata.username !== username) {
      return res.status(403).json({ error: 'Username mismatch' });
    }

    // Validate tries matches the plan
    if (parseInt(stripeSession.metadata.tries) !== parseInt(tries)) {
      return res.status(403).json({ error: 'Tries mismatch' });
    }

    // Check if a token already exists for this session (prevent duplicate tokens)
    let gameToken = stripeSession.metadata.gameToken;
    let triesRemaining;

    if (gameToken) {
      // Token already issued — return existing one
      triesRemaining = parseInt(stripeSession.metadata.triesRemaining ?? tries);
    } else {
      // Issue a new game token — store it in Stripe metadata
      gameToken = uuidv4();
      triesRemaining = parseInt(tries);

      await stripe.checkout.sessions.update(stripeSessionId, {
        metadata: {
          ...stripeSession.metadata,
          gameToken: gameToken,
          triesRemaining: String(triesRemaining),
          stripeSessionId: stripeSessionId
        }
      });
    }

    return res.status(200).json({
      gameToken,
      triesRemaining,
      username
    });

  } catch (err) {
    console.error('start-session error:', err);
    return res.status(500).json({ error: 'Session validation failed' });
  }
};
