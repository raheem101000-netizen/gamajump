// api/start-session.js
// Validates Stripe payment and issues a game token stored in PaymentIntent metadata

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
    const stripeSession = await stripe.checkout.sessions.retrieve(stripeSessionId, {
      expand: ['payment_intent']
    });

    // Must be paid
    if (stripeSession.payment_status !== 'paid') {
      return res.status(403).json({ error: 'Payment not completed' });
    }

    // Validate username matches
    if (stripeSession.metadata.username !== username) {
      return res.status(403).json({ error: 'Username mismatch' });
    }

    // Validate tries matches
    if (parseInt(stripeSession.metadata.tries) !== parseInt(tries)) {
      return res.status(403).json({ error: 'Tries mismatch' });
    }

    const paymentIntent = stripeSession.payment_intent;

    // Check if token already issued (stored in PaymentIntent metadata)
    let gameToken = paymentIntent.metadata && paymentIntent.metadata.gameToken;
    let triesRemaining;

    if (gameToken) {
      // Token already exists — return it
      triesRemaining = parseInt(paymentIntent.metadata.triesRemaining ?? tries);
    } else {
      // Issue new token — store in PaymentIntent metadata (this IS supported)
      gameToken = uuidv4();
      triesRemaining = parseInt(tries);

      await stripe.paymentIntents.update(paymentIntent.id, {
        metadata: {
          gameToken: gameToken,
          triesRemaining: String(triesRemaining),
          username: username,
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
