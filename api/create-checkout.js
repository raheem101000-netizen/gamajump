// api/create-checkout.js
// Vercel Serverless Function — creates a Stripe Checkout session
// Called when player selects a bundle on the entry page

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});
const { v4: uuidv4 } = require('uuid');

const PLANS = {
  starter: { amount: 200,  tries: 2,  label: '2 Tries — Flappy Challenge' },
  bundle:  { amount: 600,  tries: 8,  label: '8 Tries — Flappy Challenge' },
  pro:     { amount: 999,  tries: 16, label: '16 Tries — Flappy Challenge' }
};

module.exports = async function handler(req, res) {
  // Only allow POST
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { plan, username, tries, amount } = req.body;

    // Validate inputs
    if (!PLANS[plan]) {
      return res.status(400).json({ error: 'Invalid plan' });
    }
    if (!username || username.length < 2 || username.length > 16) {
      return res.status(400).json({ error: 'Invalid username' });
    }
    if (!/^[A-Z0-9_]+$/.test(username)) {
      return res.status(400).json({ error: 'Username contains invalid characters' });
    }

    // Verify amount matches plan (prevent tampering)
    if (amount !== PLANS[plan].amount) {
      return res.status(400).json({ error: 'Amount mismatch' });
    }

    // Generate a unique session ID for this purchase
    const purchaseId = uuidv4();

    // Create Stripe Checkout session
    const session = await stripe.checkout.sessions.create({
      // Payment methods controlled by Stripe Dashboard settings
      automatic_payment_methods: { enabled: true },
      line_items: [{
        price_data: {
          currency: 'gbp',
          product_data: {
            name: PLANS[plan].label,
            description: `Username: ${username} — Complete all 8 rounds without dying to win`,
          },
          unit_amount: PLANS[plan].amount,
        },
        quantity: 1,
      }],
      mode: 'payment',
      // After payment, redirect to the game with session info
      success_url: `${(process.env.BASE_URL || `https://${req.headers.host}`).replace(/\/$/,'')}/play.html?session={CHECKOUT_SESSION_ID}&username=${encodeURIComponent(username)}&tries=${PLANS[plan].tries}&pid=${purchaseId}`,
      cancel_url: `${(process.env.BASE_URL || `https://${req.headers.host}`).replace(/\/$/,'')}/?cancelled=true`,
      metadata: {
        username: username,
        plan: plan,
        tries: String(PLANS[plan].tries),
        purchaseId: purchaseId
      }
    });

    return res.status(200).json({ url: session.url });

  } catch (err) {
    console.error('Checkout error:', err);
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
};
