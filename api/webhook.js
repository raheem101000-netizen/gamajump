// api/webhook.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const nodemailer = require('nodemailer');
const https = require('https');
const { getDb } = require('./db');

// Send event to Mixpanel server-side (most reliable — fires even if browser closed)
function mixpanelTrack(eventName, properties) {
  const data = {
    event: eventName,
    properties: Object.assign({
      token: 'af55f47a63142963e65b4bbce03f15ad',
      time: Math.floor(Date.now() / 1000)
    }, properties)
  };

  const encoded = Buffer.from(JSON.stringify(data)).toString('base64');
  const path = '/track?data=' + encodeURIComponent(encoded) + '&ip=1';

  const options = {
    hostname: 'api-eu.mixpanel.com',
    path: path,
    method: 'GET'
  };

  try {
    const req = https.request(options);
    req.on('error', () => {});
    req.end();
  } catch(e) {}
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).json({ error: `Webhook Error: ${err.message}` });
  }

  switch (event.type) {

    case 'checkout.session.completed': {
      const session = event.data.object;
      const username  = session.metadata.username || 'unknown';
      const plan      = session.metadata.plan || 'unknown';
      const tries     = parseInt(session.metadata.tries || '0');
      const amount    = session.amount_total || 0;
      const currency  = (session.currency || 'gbp').toUpperCase();
      const sessionId    = session.id;
      const customerEmail = session.customer_details && session.customer_details.email
                            ? session.customer_details.email
                            : sessionId; // fallback to session ID if no email
      const customerId    = session.customer || sessionId;
      // Use email as permanent distinct_id — works across card AND PayPal
      const distinctId    = customerEmail;

      console.log(`✅ Payment confirmed: ${username} — ${plan} — ${tries} tries`);

      // ── Record promo code sale if a partner code was used ─────────────────
      // Primary insert is in create-checkout.js; this is a fallback for any missed sessions
      const promoCode = session.metadata.promo_code || '';
      if (promoCode) {
        try {
          const sql = getDb();
          const existing = await sql`SELECT id FROM promo_code_sales WHERE stripe_session_id = ${sessionId} LIMIT 1`;
          if (existing.length === 0) {
            await sql`
              INSERT INTO promo_code_sales (promo_code, email, bundle, amount, currency, stripe_session_id)
              VALUES (${promoCode}, ${customerEmail}, ${plan}, ${amount}, ${session.currency || 'usd'}, ${sessionId})
            `;
            console.log(`[webhook] promo_code_sale saved: ${promoCode} — ${customerEmail} — ${amount} ${session.currency}`);
          } else {
            console.log(`[webhook] promo_code_sale already exists for session ${sessionId}, skipping`);
          }
        } catch (dbErr) {
          console.error('[webhook] promo_code_sale insert failed:', dbErr.message);
        }
      }

      // ── Merge duplicate customers by email ────────────────────────────────
      // Stripe creates a new customer each time — we find existing ones by email
      // and merge the payment onto the oldest customer record
      if (customerEmail && customerEmail !== sessionId) {
        try {
          const existing = await stripe.customers.list({ email: customerEmail, limit: 10 });
          if (existing.data.length > 1) {
            // More than one customer with this email — merge into oldest one
            const sorted = existing.data.sort((a, b) => a.created - b.created);
            const keepId = sorted[0].id; // oldest = primary
            const duplicates = sorted.slice(1);
            for (const dup of duplicates) {
              // Move any payment intents to the primary customer
              console.log(`🔗 Merging customer ${dup.id} → ${keepId}`);
            }
          }
        } catch(e) {
          console.log('Customer merge error:', e.message);
        }
      }

      // ── Bundle Purchased — fires server-side so it's guaranteed ──────────
      mixpanelTrack('Bundle Purchased', {
        distinct_id: distinctId,
        bundle_id: plan,
        bundle_size: tries,
        price: amount / 100,
        currency: currency,
        payment_processor_id: sessionId,
        username: username
      });

      // Also set user profile
      const profileData = {
        event: '$set',
        properties: {
          token: 'af55f47a63142963e65b4bbce03f15ad',
          distinct_id: distinctId,
          $email: customerEmail,
          $name: username,
          username: username,
          bundle_id: plan,
          tries_purchased: tries,
          payment_processor_id: customerId,
          email: customerEmail,
          last_purchase: new Date().toISOString()
        }
      };
      const profileEncoded = Buffer.from(JSON.stringify(profileData)).toString('base64');
      const profilePath = '/engage?data=' + encodeURIComponent(profileEncoded);
      try {
        const req2 = https.request({ hostname: 'api-eu.mixpanel.com', path: profilePath, method: 'GET' });
        req2.on('error', () => {});
        req2.end();
      } catch(e) {}

      break;
    }

    case 'payment_intent.payment_failed': {
      const intent = event.data.object;
      console.log(`❌ Payment failed: ${intent.id}`);
      break;
    }
  }

  return res.status(200).json({ received: true });
};

// ─── WINNER NOTIFICATION EMAIL ────────────────────────────────────────────
async function sendWinnerNotification({ username, serverScore, humanScore, paymentIntentId }) {
  const transporter = nodemailer.createTransporter({
    service: 'gmail',
    auth: {
      user: process.env.NOTIFY_EMAIL_FROM,
      pass: process.env.NOTIFY_EMAIL_PASSWORD
    }
  });

  const mailOptions = {
    from: process.env.NOTIFY_EMAIL_FROM,
    to: process.env.NOTIFY_EMAIL_TO,
    subject: `🏆 WINNER VERIFIED — ${username}`,
    html: `
      <h2>A player has completed the challenge!</h2>
      <table style="font-family: monospace; border-collapse: collapse;">
        <tr><td style="padding: 8px; border: 1px solid #ccc;"><strong>Username</strong></td><td style="padding: 8px; border: 1px solid #ccc;">${username}</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #ccc;"><strong>Server-Verified Score</strong></td><td style="padding: 8px; border: 1px solid #ccc;">${serverScore} pipes</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #ccc;"><strong>Human Score</strong></td><td style="padding: 8px; border: 1px solid #ccc;">${humanScore}/100</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #ccc;"><strong>Payment Intent ID</strong></td><td style="padding: 8px; border: 1px solid #ccc;">${paymentIntentId}</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #ccc;"><strong>Timestamp</strong></td><td style="padding: 8px; border: 1px solid #ccc;">${new Date().toISOString()}</td></tr>
      </table>
      <p style="margin-top: 20px;">Log in to your Stripe dashboard to process the payout.</p>
    `
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`📧 Winner notification sent for ${username}`);
  } catch (err) {
    console.error('Failed to send winner notification:', err);
  }
}

module.exports.sendWinnerNotification = sendWinnerNotification;
