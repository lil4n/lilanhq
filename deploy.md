# Deploying LilanHQ online

LilanHQ is a single zero-dependency Node process that keeps everything in one JSON file (`DATA_DIR/store.json`).
To let real customers use the enquiry form, booking page and phone push, it has to run on a public HTTPS URL.

## What you need

1. A hosting account (adult's account / card may be required).
2. A persistent disk mounted at `DATA_DIR` (e.g. `/var/data`) — this holds `store.json` with settings, Gmail tokens, login, leads, etc. Without a disk, data is lost on every redeploy.
3. Environment variables: `HOST=0.0.0.0`, `PORT` (usually set by the host), `DATA_DIR=/var/data`, and `SETUP_TOKEN=<a long random string>` (required to create the first owner account on a public host — if left empty the server prints a random one in the log at boot).
4. HTTPS — every host below provides it automatically. HTTPS is required for secure cookies, PWA install and Web Push.

A public **`/demo`** page is included: it shows a plumber demo workspace in a separate temporary store and never touches the real business data, so prospects can try the app before signing in. The first-run **setup wizard** appears when a brand-new install has no owner yet (trade preset, details, price list, review link, booking hours).

## Option A — Render (Blueprint)

1. Push this folder to a GitHub repo (the `.gitignore` keeps `server/data/` out).
2. Render → New → Blueprint → pick the repo. `render.yaml` creates a Node web service with a 1 GB disk at `/var/data`.
3. After deploy, open `https://<service>.onrender.com/login` and create your owner account immediately (use `SETUP_TOKEN` if set; otherwise the server log shows the generated token).
4. Gmail OAuth (optional): create a Google Cloud OAuth client of type **Web application** with the authorised redirect URI `https://<service>.onrender.com/api/connect/gmail/callback` (enable the Gmail API and add each connecting Gmail as a test user while the consent screen is in Testing). On a hosted https request the app derives this callback URL from the request host automatically. Seed the client with the env vars `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` (and optionally `GMAIL_REDIRECT_URI`) so it survives restarts and is ready when the "Connect Gmail" button is clicked. Local installs can still use a Desktop client + a `http://localhost:...` redirect URI.
5. Update the WhatsApp webhook URL in Meta to `https://<service>.onrender.com/api/webhooks/whatsapp` if you use it.

Note: Render's free plan sleeps and has no persistent disk — use the Starter plan (or a VPS) for a real business.

## Option B — Railway / Fly.io / any Docker host

- `Dockerfile` is included. Build it and mount a volume at `/data`.
- Fly.io: `fly launch` → add a volume → set `DATA_DIR=/data`, `HOST=0.0.0.0`.
- Railway: deploy from repo, add a volume at `/data`, set `DATA_DIR=/data`, `HOST=0.0.0.0`.

## Option C — Your own VPS (Hetzner, DigitalOcean, etc.)

```bash
# Node 20+ on the server
git clone <your repo> lilanhq && cd lilanhq
SETUP_TOKEN=<long-random-string> HOST=127.0.0.1 PORT=8899 DATA_DIR=/var/lib/lilanhq node server/server.js   # behind nginx/Caddy for HTTPS
```

`SETUP_TOKEN` is required for the first-run owner setup whenever requests come through a proxy (or from anywhere other than direct loopback). If you leave it unset, a random token is printed in the log at boot — use that on the `/login` first-run form.

Put Caddy or nginx in front for HTTPS, or run `docker build -t lilanhq . && docker run -d -p 127.0.0.1:8899:8899 -v lilanhq-data:/data lilanhq`.

## Live instance

A free Render web service is deployed from `https://github.com/lil4n/lilanhq` and served publicly at **https://www.lilanhq.dynv6.net** (custom domain via dynv6: CNAME `www.lilanhq.dynv6.net` → `lilanhq.onrender.com`, TLS certificate issued by Render, and the Google OAuth callback for the new domain is registered on the LilanHQ Web App client). The permanent Render address **https://lilanhq.onrender.com** stays live as the fallback (Docker runtime, Free plan, env `SETUP_TOKEN` set in the Render dashboard). The free plan has no persistent disk, so the workspace resets when the instance sleeps or redeploys — use the Starter plan with a 1 GB disk (as in `render.yaml`) for a real client. The hosted first-run guard keeps `/app` and the API closed until the owner signs in or runs first-run setup with the setup token.

Public-repository services on Render do not receive push webhooks: after `git push`, open the service → **Manual Deploy → Deploy latest commit** (or add a Render deploy hook). After a redeploy on the free plan the store is fresh again: create the owner login with the setup token, then apply the trade preset (first-run wizard or `POST /api/settings/preset`).

## After deploying — checklist

- [ ] Create the owner login at `/login` first (otherwise anyone with the link sees the dashboard). Keep `SETUP_TOKEN` set before the first visit.
- [ ] Check `/demo` works without logging in (it uses its own temporary store).
- [ ] Run the setup wizard (or Settings -> Setup wizard) to pick your trade, price list, review link and booking hours.
- [ ] Gmail: add the new callback URL in Google Cloud and reconnect in Admin -> Gmail.
- [ ] Test `/enquiry` and `/book` from a phone on mobile data.
- [ ] Enable phone push in the bell drawer on your phone (install the app to the home screen first on iPhone).
- [ ] Optional: SMS alerts (Twilio) in Admin -> Alerts; WhatsApp + Instagram/Facebook webhook URLs in Admin -> Channels; Google Calendar in Calendar; Google Business Profile in Admin (needs Google approval for Business Profile API access).
- [ ] Backups: automatic backups land in `DATA_DIR/backups/` (every 6h by default, last 14 kept) and can be downloaded/restored from Admin -> Backups. Copy `DATA_DIR/store.json` somewhere safe too (it contains your login hash, Gmail tokens and all business data — never share it).

## Security notes

- Passwords are hashed with scrypt; sessions are HttpOnly, SameSite=Lax cookies signed with a per-install secret (Secure flag set automatically behind an HTTPS proxy that sends `X-Forwarded-Proto: https`).
- Keep `HOST=0.0.0.0` only on a host with HTTPS; locally keep the default `127.0.0.1`.
- Rate limits: 8 website enquiries / 10 min / IP, 8 booking attempts / 10 min / IP, 12 failed logins / 10 min / IP.
- The server sends `Content-Security-Policy` (no inline/remote scripts beyond the app's own files; `frame-ancestors *` only for `/enquiry` and `/book`), `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options: DENY` (except embeddable pages) and HSTS behind HTTPS.
- First-run account creation is protected by `SETUP_TOKEN` whenever the server is not bound to loopback (auto-generated and printed if unset); `/app` and the whole API return 401 until you sign in.
- Staff logins cannot change settings, integrations, staff or backups; only the owner can manage staff, backups and Gmail/SMS/webhooks.
