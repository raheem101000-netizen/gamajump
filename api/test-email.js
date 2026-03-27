module.exports = async function handler(req, res) {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer REMOVED',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'All Or Nothing <onboarding@resend.dev>',
        to: 'REMOVED',
        subject: '✅ TEST EMAIL — Resend is working',
        html: '<h1 style="color:green;">If you see this, emails are working!</h1>'
      })
    });

    const text = await response.text();
    console.log('Resend response:', text);

    if (response.ok) {
      return res.status(200).json({ ok: true, message: 'Email sent!' });
    } else {
      return res.status(500).json({ error: text });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
