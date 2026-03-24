// api/create-checkout.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});

const PLANS = {
  starter: { amount: 200, tries: 4,  label: 'Bundle 1 — 4 Tries' },
  bundle:  { amount: 600, tries: 15, label: 'Bundle 2 — 15 Tries' },
  pro:     { amount: 999, tries: 40, label: 'Bundle 3 — 40 Tries' }
};

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { plan, username, email, tries, amount } = req.body;

    if (!PLANS[plan]) return res.status(400).json({ error: 'Invalid plan' });
    if (!username || username.length < 2 || username.length > 16) return res.status(400).json({ error: 'Invalid username' });
    if (!/^[A-Z0-9_]+$/.test(username)) return res.status(400).json({ error: 'Invalid username characters' });
    if (amount !== PLANS[plan].amount) return res.status(400).json({ error: 'Amount mismatch' });

    const baseUrl = (process.env.BASE_URL || `https://${req.headers.host}`).replace(/\/$/, '');
    const planConfig = PLANS[plan];

    // Look up existing Stripe customer by email to avoid duplicates
    let existingCustomerId = null;
    if (email) {
      try {
        const existing = await stripe.customers.list({ email: email, limit: 1 });
        if (existing.data.length > 0) {
          existingCustomerId = existing.data[0].id;
        }
      } catch(e) {}
    }

    const sessionParams = {
      payment_method_types: ['card', 'paypal', 'link'],
      line_items: [{
        price_data: {
          currency: 'gbp',
          product_data: {
            name: planConfig.label,
            description: `Complete all 8 rounds without dying to win £1,000`,
          },
          unit_amount: planConfig.amount,
        },
        quantity: 1,
      }],
      mode: 'payment',
      success_url: `${baseUrl}/play.html?session={CHECKOUT_SESSION_ID}&username=${encodeURIComponent(username)}&tries=${planConfig.tries}&plan=${plan}&email=${encodeURIComponent(email || '')}`,
      cancel_url: `${baseUrl}/?cancelled=true`,
      metadata: {
        username:     username,
        bundle_id:    plan,
        bundle_label: planConfig.label,
        tries:        String(planConfig.tries),
        bundle_tries: String(planConfig.tries),
        bundle_price: String(planConfig.amount),
        plan:         plan
      }
    };

    // Attach to existing customer or create new one
    if (existingCustomerId) {
      sessionParams.customer = existingCustomerId;
    } else {
      sessionParams.customer_creation = 'always';
      if (email) sessionParams.customer_email = email;
    }

    const session = await stripe.checkout.sessions.create(sessionParams);

    return res.status(200).json({ url: session.url });

  } catch (err) {
    console.error('Checkout error:', err);
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
};
