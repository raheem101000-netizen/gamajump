# GamaJump

A browser flappy-style skill game where players buy tries and win a $500 prize by clearing all 8 rounds, with server-side anti-cheat checks on every run.

**Live:** https://gama-jump-floppy-bird.vercel.app

## What it is

GamaJump is a paid skill challenge built around a flappy-style game. Players buy a bundle of tries through Stripe Checkout, then play in the browser while the game reports each flap, pipe and round to the server. A win only counts if the server's own record of the run passes its checks; the player then gets a win code and the owner is notified to pay out.

## Key features

- **8-round challenge mode** with a $500 prize, plus a weekly leaderboard mode (currently hidden on the home page).
- **Stripe Checkout bundles** – three try bundles per mode, with partner promo codes that take 10% off; the server rejects any amount that doesn't match the plan.
- **Server-side anti-cheat** – the server tracks flap timing, flap velocity, pipe timing, pipe order and round order, flags inhuman or scripted patterns, computes a "human score", and refuses a win claim the server didn't see happen.
- **Win codes and owner alerts** – a verified win generates a `WIN-XXXX-XXXX` code, emails the owner via Resend and sends a Pusher event.
- **Weekly leaderboard in Postgres** – scores are saved on every run; a Vercel cron freezes the board on Sunday (final standings emailed) and archives and resets it on Monday, with a GitHub Actions workflow as a backup trigger.
- **Affiliate program** – a sign-up page for partners and a dashboard showing sales per promo code without exposing customer emails, plus a monthly promo-code report by email.
- **Purchase tracking** – the Stripe webhook records promo sales, merges duplicate Stripe customers by email and sends purchase events to Mixpanel server-side.

## Tech stack

- **Frontend:** static HTML, CSS and JavaScript (jQuery), Mixpanel for analytics
- **Backend:** Node.js serverless functions (`api/`) on Vercel
- **Database:** Neon Postgres (`@neondatabase/serverless`)
- **Payments:** Stripe Checkout and webhooks
- **Messaging:** Resend and Nodemailer (email), Pusher (real-time events)
- **Hosting / scheduling:** Vercel (hosting and cron jobs), GitHub Actions

## Architecture

- **Frontend** – static pages in `public/` (`index.html` home and checkout, `play.html` game, `leaderboard.html`, `refer.html`, `affiliate.html`), served through rewrites in `vercel.json`.
- **Backend** – one serverless function per file in `api/`: checkout (`create-checkout`), session and try tracking (`start-session`, `start-try`), anti-cheat (`game-event`), leaderboard, affiliate stats, the Stripe webhook and an admin endpoint protected by a secret for setup, weekly freeze/reset and reports.
- **Database** – Neon Postgres holds the leaderboard, its weekly archive, a score log and promo-code sales. Tables are created by `GET /api/admin?action=setup`.
- **Payments** – Stripe Checkout sessions; the number of tries used is stored in Stripe metadata, so the payment record is the source of truth for tries.
- **Hosting** – Vercel serves the static files and functions and runs the cron jobs.

```mermaid
flowchart LR
  P[Player browser] -->|static pages| V[Vercel]
  P -->|checkout| F[api/ functions]
  P -->|flap / pipe / round events| F
  F --> S[Stripe]
  S -->|webhook| F
  F --> DB[(Neon Postgres)]
  F --> R[Resend email]
  F --> PU[Pusher]
  C[Vercel cron + GitHub Actions] -->|freeze / reset| F
```

## My role

I designed, product-managed and built this, and I own the product, design and architecture decisions.

## Run locally

Requirements: Node.js 24 and the [Vercel CLI](https://vercel.com/docs/cli).

```bash
npm install
cp .env.example .env   # then fill in your own values
npm run dev            # runs `vercel dev`
```

Create the database tables once the server is running:

```bash
curl -H "Authorization: Bearer $SETUP_SECRET" "http://localhost:3000/api/admin?action=setup"
```

Environment variables (names only; see `.env.example`):

`DATABASE_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `BASE_URL`, `SETUP_SECRET`, `CRON_SECRET`, `RESEND_API_KEY`, `OWNER_EMAIL`, `PROMO_CODES` (JSON: partner and access codes), `PUSHER_APP_ID`, `PUSHER_KEY`, `PUSHER_SECRET`, `PUSHER_CLUSTER`, `NOTIFY_EMAIL_FROM`, `NOTIFY_EMAIL_PASSWORD`, `NOTIFY_EMAIL_TO`

Deploy with `npm run deploy` (`vercel --prod`).

## Screenshots

Screenshots go in [`docs/screenshots/`](docs/screenshots/).
