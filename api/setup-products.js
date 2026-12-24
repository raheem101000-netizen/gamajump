// api/setup-products.js
// Run this ONCE to create your 3 bundles as real Stripe Products
// Call it with the header Authorization: Bearer <SETUP_SECRET>:
//   curl -H "Authorization: Bearer $SETUP_SECRET" https://yoursite.vercel.app/api/setup-products
// After running, it prints the Price IDs — add them to Vercel env vars

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});
const { hasBearerSecret } = require('./_auth');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });

  // Only run with the setup secret in the Authorization header (never in the URL)
  if (!hasBearerSecret(req, process.env.SETUP_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const bundles = [
      { id: 'starter', name: 'Bundle 1 — 2 Tries',  description: '2 attempts at the £1,000 prize. Complete all 8 rounds without dying to win.', amount: 50,  tries: 2  },
      { id: 'bundle',  name: 'Bundle 2 — 8 Tries',    description: '8 attempts at the £1,000 prize. Best value — £0.75 per try.', amount: 600, tries: 8  },
      { id: 'pro',     name: 'Bundle 3 — 16 Tries',     description: '16 attempts at the £1,000 prize. Maximum chances — £0.62 per try.', amount: 999, tries: 16 },
    ];

    const results = {};

    for (const bundle of bundles) {
      // Create Product
      const product = await stripe.products.create({
        name: bundle.name,
        description: bundle.description,
        metadata: {
          bundle_id: bundle.id,
          tries: String(bundle.tries),
          game: 'all-or-nothing'
        }
      });

      // Create Price attached to Product
      const price = await stripe.prices.create({
        product: product.id,
        unit_amount: bundle.amount,
        currency: 'gbp',
        metadata: {
          bundle_id: bundle.id,
          tries: String(bundle.tries)
        }
      });

      results[bundle.id] = {
        product_id: product.id,
        price_id: price.id,
        env_key: `STRIPE_PRICE_${bundle.id.toUpperCase()}`,
        amount: bundle.amount,
        tries: bundle.tries
      };

      console.log(`✅ Created ${bundle.name}: ${price.id}`);
    }

    // Return the env vars to add to Vercel
    return res.status(200).json({
      success: true,
      message: 'Products created! Add these to your Vercel environment variables:',
      env_vars: {
        STRIPE_PRICE_STARTER: results.starter.price_id,
        STRIPE_PRICE_BUNDLE:  results.bundle.price_id,
        STRIPE_PRICE_PRO:     results.pro.price_id,
      },
      products: results
    });

  } catch (err) {
    console.error('Setup error:', err);
    return res.status(500).json({ error: err.message });
  }
};
