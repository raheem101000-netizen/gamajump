// /api/test-email.js

export default async function handler(req, res) {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'Test <onboarding@resend.dev>',
        to: process.env.OWNER_EMAIL,
        subject: '✅ TEST EMAIL',
        html: '<h1>If you see this, Resend works</h1>'
      })
    });

    const text = await response.text();
    console.log(text);

    return res.status(200).json({ ok: true });

  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'fail' });
  }
}
