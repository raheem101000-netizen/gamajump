// api/webhook.js
// Stripe webhook — called by Stripe when payment events occur
// This is how we know a payment was genuinely completed

const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const nodemailer = require('nodemailer');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const sig = req.headers['stripe-signature'];
  let event;

  try {
    // Verify the webhook came from Stripe (not a fake request)
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).json({ error: `Webhook Error: ${err.message}` });
  }

  // Handle events
  switch (event.type) {

    case 'checkout.session.completed': {
      const session = event.data.object;
      console.log(`✅ Payment confirmed: ${session.metadata.username} — ${session.metadata.plan} — ${session.metadata.tries} tries`);
      // Payment confirmed — session can now be activated in start-session.js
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
// Called from game-event.js when a win is confirmed
async function sendWinnerNotification({ username, serverScore, humanScore, paymentIntentId }) {
  // Configure with your email provider (Gmail, SendGrid, etc.)
  // Replace with your actual email config
  const transporter = nodemailer.createTransporter({
    service: 'gmail',
    auth: {
      user: process.env.NOTIFY_EMAIL_FROM,
      pass: process.env.NOTIFY_EMAIL_PASSWORD
    }
  });

  const mailOptions = {
    from: process.env.NOTIFY_EMAIL_FROM,
    to: process.env.NOTIFY_EMAIL_TO, // your email — where you get notified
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
