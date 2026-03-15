// api/create-checkout.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});

// ── Bundle definitions ────────────────────────────────────────────────────
// These match the Stripe Product/Price IDs you create in your dashboard
// After running setup-products.js once, paste the price IDs into .env and here
const PLANS = {
  starter: {
    amount: 50,
    tries: 2,
    label: 'Bundle 1 — 2 Tries',
    priceEnvKey: 'STRIPE_PRICE_STARTER'
  },
  bundle: {
    amount: 600,
    tries: 8,
    label: 'Bundle 2 — 8 Tries',
    priceEnvKey: 'STRIPE_PRICE_BUNDLE'
  },
  pro: {
    amount: 999,
    tries: 16,
    label: 'Bundle 3 — 16 Tries',
    priceEnvKey: 'STRIPE_PRICE_PRO'
  }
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

    // ── Check if Stripe Price IDs are configured ──────────────────────────
    // If yes, use them (proper product tracking in Stripe dashboard)
    // If no, fall back to price_data (still works, just no product analytics)
    const priceId = process.env[planConfig.priceEnvKey];

    let lineItem;
    if (priceId) {
      // Use pre-created Stripe Product/Price — shows up as named product in dashboard
      lineItem = {
        price: priceId,
        quantity: 1
      };
    } else {
      // Fallback — creates anonymous price (no product analytics)
      lineItem = {
        price_data: {
          currency: 'gbp',
          product_data: {
            name: planConfig.label,
            description: `Username: ${username} — Complete all 8 rounds without dying to win`,
            metadata: { bundle_id: plan, tries: String(planConfig.tries) }
          },
          unit_amount: planConfig.amount,
        },
        quantity: 1
      };
    }

    // ── Look up existing Stripe customer by email to link repeat purchases ─
    // We can't get email before checkout, so we use customer_creation: 'always'
    // and Stripe will handle deduplication if they use the same email

    const sessionParams = {
      payment_method_types: ['card', 'paypal', 'link'],
      line_items: [lineItem],
      mode: 'payment',
      success_url: `${baseUrl}/play.html?session={CHECKOUT_SESSION_ID}&username=${encodeURIComponent(username)}&tries=${planConfig.tries}&plan=${plan}&email=${encodeURIComponent(email || '')}`,
      cancel_url: `${baseUrl}/?cancelled=true`,
      metadata: {
        username:     username,
        bundle_id:    plan,
        bundle_label: planConfig.label,
        bundle_tries: String(planConfig.tries),
        bundle_price: String(planConfig.amount),
        plan:         plan
      }
    };

    // Look up existing customer by email — attach if found, create if not
    if (email) {
      try {
        const existing = await stripe.customers.list({ email: email, limit: 1 });
        if (existing.data.length > 0) {
          sessionParams.customer = existing.data[0].id;
        } else {
          sessionParams.customer_creation = 'always';
          sessionParams.customer_email = email;
        }
      } catch(e) {
        sessionParams.customer_creation = 'always';
      }
    } else {
      sessionParams.customer_creation = 'always';
    }

    const session = await stripe.checkout.sessions.create(sessionParams);

    return res.status(200).json({ url: session.url });

  } catch (err) {
    console.error('Checkout error:', err);
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
};
