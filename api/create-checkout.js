// api/create-checkout.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-06-20'
});
const { getDb } = require('./db');
const { isPartnerCode, isAccessCode } = require('./_promo');

const PLANS = {
  starter: { amount: 299,  tries: 4,  label: 'Bundle 1 — 4 Tries',  currency: 'usd' },
  bundle:  { amount: 699,  tries: 15, label: 'Bundle 2 — 15 Tries', currency: 'usd' },
  pro:     { amount: 1199, tries: 40, label: 'Bundle 3 — 40 Tries', currency: 'usd' }
};

const CHALLENGE_PLANS = {
  starter: { amount: 699,  tries: 10, label: '500 Challenge — 10 Tries', currency: 'usd' },
  bundle:  { amount: 1799, tries: 30, label: '500 Challenge — 30 Tries', currency: 'usd' },
  pro:     { amount: 3499, tries: 70, label: '500 Challenge — 70 Tries', currency: 'usd' }
};

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Promo code check for the homepage (the codes live in PROMO_CODES, not in the page):
  // POST { action: 'check-promo', kind: 'partner' | 'access', code } → { valid }
  if (req.body && req.body.action === 'check-promo') {
    const code = String(req.body.code || '').slice(0, 50);
    const valid = req.body.kind === 'access' ? isAccessCode(code) : isPartnerCode(code);
    return res.status(200).json({ valid });
  }

  try {
    const { plan, username, email, tries, amount, mode, partnerCode } = req.body;

    const planTable   = mode === 'challenge' ? CHALLENGE_PLANS : PLANS;
    const isPartner   = isPartnerCode(partnerCode);
    const finalAmount = isPartner ? Math.round(planTable[plan] && planTable[plan].amount * 0.9) : (planTable[plan] && planTable[plan].amount);

    if (!planTable[plan]) return res.status(400).json({ error: 'Invalid plan' });
    if (!username || username.length < 2 || username.length > 16) return res.status(400).json({ error: 'Invalid username' });
    if (!/^[A-Z0-9_]+$/.test(username)) return res.status(400).json({ error: 'Invalid username characters' });
    if (amount !== finalAmount) return res.status(400).json({ error: 'Amount mismatch' });

    const baseUrl = (process.env.BASE_URL || `https://${req.headers.host}`).replace(/\/$/, '');
    const planConfig = planTable[plan];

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
          currency: planConfig.currency,
          product_data: {
            name: planConfig.label,
            description: mode === 'challenge'
              ? `Complete all 8 rounds to win $500`
              : `Weekly Top 5 Leaderboard — Top 5 players win prizes every Monday`,
          },
          unit_amount: finalAmount,
        },
        quantity: 1,
      }],
      mode: 'payment',
      success_url: `${baseUrl}/play.html?session={CHECKOUT_SESSION_ID}&username=${encodeURIComponent(username)}&tries=${planConfig.tries}&plan=${plan}&email=${encodeURIComponent(email || '')}${isPartner ? '&partnerCode=' + encodeURIComponent(String(partnerCode).toUpperCase()) : ''}`,
      cancel_url: `${baseUrl}/?cancelled=true`,
      metadata: {
        username:      username,
        bundle_id:     plan,
        bundle_label:  planConfig.label,
        tries:         String(planConfig.tries),
        bundle_tries:  String(planConfig.tries),
        bundle_price:  String(finalAmount),
        plan:          plan,
        promo_code:       isPartner ? String(partnerCode).toUpperCase() : '',
        discount_applied: isPartner ? '10%' : '',
        game_mode:        mode === 'challenge' ? 'Challenge Mode' : 'Weekly Leaderboard'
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

    // Record promo code sale immediately — webhook is unreliable (Vercel parses raw body)
    if (isPartner) {
      const promoCode = String(partnerCode).toUpperCase();

      try {
        const sql = getDb();
        await sql`ALTER TABLE promo_code_sales ADD COLUMN IF NOT EXISTS email VARCHAR(255)`;
        await sql`
          INSERT INTO promo_code_sales (promo_code, email, bundle, amount, currency, stripe_session_id)
          VALUES (${promoCode}, ${email || ''}, ${plan}, ${finalAmount}, ${planConfig.currency}, ${session.id})
        `;
        console.log(`[create-checkout] promo_code_sale saved: ${promoCode} — ${email} — ${finalAmount} ${planConfig.currency} — ${session.id}`);
      } catch (dbErr) {
        console.error('[create-checkout] promo_code_sale insert failed:', dbErr.message);
      }

      try {
        const apiKey = process.env.RESEND_API_KEY;
        const emailBody = [
          `Promo Code: ${promoCode}`,
          `Player Email: ${email || '(none)'}`,
          `Bundle: ${planConfig.label}`,
          `Amount: $${(finalAmount / 100).toFixed(2)} ${planConfig.currency.toUpperCase()}`,
          `Time: ${new Date().toUTCString()}`
        ].join('\n');
        const emailRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: 'GamaJump <onboarding@resend.dev>',
            to:   process.env.OWNER_EMAIL,
            subject: `GamaJump — New Promo Code Sale — ${promoCode}`,
            text: emailBody
          })
        });
        console.log(`[create-checkout] promo sale email status: ${emailRes.status}`);
      } catch (emailErr) {
        console.error('[create-checkout] promo sale email failed:', emailErr.message);
      }
    }

    return res.status(200).json({ url: session.url });

  } catch (err) {
    console.error('Checkout error:', err);
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
};
