# LilanHQ

LilanHQ is an all-in-one AI front desk for local trades and service businesses: Google review replies, Gmail replies, leads, quotes, calendar, documents and history in one dashboard with one voice. Zero-dependency Node server + static dashboard.

**One promise everywhere:** LilanHQ drafts replies in seconds — even at 2am — ready for the owner to approve in the morning. Nothing goes out without the owner's click.

## Live instances

- **Hosted landing + demo (Render, free instance):** https://www.lilanhq.dynv6.net (Render fallback: https://lilanhq.onrender.com) — the public landing, 50-second demo video and `/demo` work without login; `/app` is protected by the owner login (`lil4ndigital@gmail.com`). Free Render instances sleep when idle (first request can take ~50 s) and have an ephemeral filesystem, so the workspace resets on restart/redeploy — the hosted first-run guard keeps `/app` and the API closed behind `SETUP_TOKEN` until the owner signs in or sets up again.
- **Public HTTPS link from this PC (Cloudflare quick tunnel):** `cloudflared tunnel --url http://127.0.0.1:8899` — `C:\Users\lilan\.t3\tools\lhq\ensure.ps1` keeps the server and tunnel alive (logon shortcut + 10-minute scheduled task) and writes the current URL to `C:\Users\lilan\.t3\tools\lhq\url.txt`.

## Run

```
node server/server.js
```

- Landing page:  http://127.0.0.1:8899/
- Live demo:     http://127.0.0.1:8899/demo  (plumber sample workspace, separate temporary store, changes are not saved)
- Dashboard:     http://127.0.0.1:8899/app   (redirects to `/login` once an owner account exists)
- Windows: double-click `start.cmd`

Environment variables (all optional):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8899` | Port to listen on |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` for LAN/tunnel access) |
| `DATA_DIR` | `server/data` | Where `store.json` and `backups/` live |
| `SETUP_TOKEN` | _(auto-generated &amp; printed in the log)_ | Token required to create the first owner account from a hosted or proxied browser (non-loopback or behind `X-Forwarded-*`). Direct local requests on `127.0.0.1` do not need it. The `/login` first-run form asks for the token when required. |
| `REVIEW_AI_KEY` | _(empty)_ | Seed for the optional AI key used for AI-written drafts (works with the provider saved in Settings -> Advanced; default Gemini). Never falls back to `GOOGLE_API_KEY`. |
| `BOOTSTRAP_EMAIL` / `BOOTSTRAP_PASSWORD` / `BOOTSTRAP_NAME` / `BOOTSTRAP_PRESET` | _(empty)_ | Optional first-boot bootstrap: if the store has no owner account yet, create it from these values (and apply a trade preset with its sample workspace when `BOOTSTRAP_PRESET` is plumber / electrician / handyman). Keeps hosted instances with an ephemeral disk usable after every reset. |
| `STATE_GH_REPO` / `STATE_GH_TOKEN` / `STATE_SYNC_KEY` | _(empty)_ | Optional GitHub state mirror: `owner/repo` of a private repo + a token allowed to read/write its contents + an encryption passphrase. When set, `store.json` is pulled from GitHub on boot (before bootstrap) and pushed after every save, so a host with an ephemeral disk keeps its workspace and Gmail connection across sleeps/redeploys. `STATE_GH_BRANCH` (default `main`) and `STATE_GH_PATH` (default `lilanhq-store.json`) are optional. If the boot pull fails, pushes are paused so the remote copy can never be overwritten by an empty workspace. `/api/health` reports `stateSync` status. |
| `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` / `GMAIL_REDIRECT_URI` | _(empty)_ | Optional seed for the Google OAuth client (same values can be saved in Admin -> Gmail). |
| `GMAIL_POLL_MINUTES` | `2` | Minutes between automatic Gmail inbox syncs (`0` disables polling; can also be toggled in Admin -> Gmail). |
| `BACKUP_HOURS` | `6` | Hours between automatic store backups (`0` disables the timer; manual Backup now still works). |
| `GMAIL_AUTH_URL` / `GMAIL_TOKEN_URL` / `GMAIL_API_BASE` / `GMAIL_REVOKE_URL` | Google endpoints | Override Google endpoints (used by the mock-server tests). |
| `GCAL_API_BASE` | Google endpoint | Override the Google Calendar API base URL (used by tests). |
| `GBP_API_BASE` / `GBP_ACCOUNTS_BASE` | Google endpoints | Override the Google Business Profile endpoints (used by tests). |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM` / `TWILIO_TO` | _(empty)_ | Optional seed for SMS alerts. `TWILIO_API_BASE` overrides the Twilio endpoint for tests. |

## Features

- **Today queue:** Reply now / Chase / Finish work queue plus a quick-start checklist. Chase now includes lead follow-ups, quote follow-up nudges, quotes about to expire and review reminders. Quote follow-ups can be sent for real through Gmail (**Approve & send via Gmail**) when Gmail is connected.
- **Reviews:** paste a review in, or let the **Gmail review bridge** turn Google Business Profile review-notification emails in Gmail into reviews with drafted replies automatically (no Google approval needed). **Google Business Profile** integration (`server/lib/gbp.js`) does real OAuth (`business.manage`), imports reviews with drafts and posts **Approve & post to Google** directly to Google — it needs Google to approve Business Profile API access for the Cloud project. Approving a non-Google review records the reply locally for copying into Google.
- **Emails (Gmail):** connect your own Gmail via OAuth (Admin -> Gmail). Unread inbox emails are fetched, classified (booking / quote / complaint / question / general) and drafted; **Approve & send via Gmail** sends in the same thread and marks the message read. Gmail -> Leads uses `looksLikeLeadEmail()` so only real customer enquiries become leads (bulk mail, automated senders, receipts, marketing and self-mail are ignored or imported quietly with no ping). Background auto-sync can be switched off (`gmailAutoSync`).
- **Leads:** enquiries arrive from the built-in **website enquiry form** (`/enquiry`), the **booking page** (`/book`), Gmail enquiries, WhatsApp / Instagram / Facebook webhooks, **Log missed call** (one-tap text-back draft with `sms:` and WhatsApp links), or manually. Every new lead gets a first-reply draft, a hot / warm / cold label and a notification; contacted leads get a follow-up draft and due badge. Review requests can be drafted, sent via WhatsApp / email and tracked with a 3-day reminder.
- **Public quote signing & deposits:** the `/quote/<uuid>` page lets a customer type their name to e-sign and accept (or decline); accepting creates the invoice automatically. If a payment link (Stripe / Revolut / SumUp...) and deposit % are set in Settings, the quote page shows a "Pay deposit" button and invoices/emails show "Pay online".
- **Customers (CRM-light view):** the Customers tab groups every lead, quote, invoice and reminder by email/phone, with search, lifetime paid / unpaid totals, history timeline, a re-engagement message draft and one-click New quote / New invoice.
- **Service reminders:** reminders (1-24 months ahead) are created from a paid invoice or a customer; due reminders appear in Today -> Chase and in the Customers tab, with Gmail draft / Done / Delete.
- **Twilio text-back — never miss a call:** with Twilio configured (Account SID, auth token, Twilio number) point the number's **A call comes in** webhook at `POST /api/webhooks/twilio/voice`. Incoming calls are signature-verified (Twilio's HMAC-SHA1 request validator), can ring the owner's phone first (`forwardTo`, configurable timeout), and when the call ring-outs, is declined/busy, or no forwarding phone is set, the caller gets an automatic SMS text-back within seconds and is logged as a hot, contacted lead (`Missed call (auto)`). Duplicate webhook retries are idempotent, the same caller isn't double-texted inside the 24h cooldown, and withheld/anonymous callers are skipped. Settings: `autoTextBack`, `forwardTo`, `ringSeconds`, `missedText` (supports `{signature}`, `{business}`, `{phone}`) on `POST /api/sms/config`. Manual **Log missed call** and phone-lead SMS (`POST /api/leads/:id/sms`) still work as before; without Twilio it stays copy/open-in-Messages.
- **Invoices (money loop):** turn an accepted quote (or a manual job) into a numbered invoice (`INV-YYYY-0001`, 14-day due date), print/save the public `/invoice/<id>` page as PDF, send it via Gmail, send a friendly payment reminder (copy, Gmail compose or send via Gmail), mark it paid/unpaid, and after payment request a Google review. Deleting an invoice never frees its number.
- **Quotes:** quote builder from the editable price list, totals, configurable validity days, monotonic `Q-YYYY-0001` refs, printable `/quote/<id>` page, **Email quote** (mailto), and a **follow-up nudge** that becomes due after `followUpDays` once a quote is marked sent (copy / email / mark follow-up sent).
- **Calendar:** month grid + upcoming list built from bookings, manual appointments (`+ New appointment`) and read-only **Google Calendar** events. Connecting Google Calendar (`calendar.events` scope) pushes new bookings as events and deletes them with the lead.
- **Documents:** paste invoice / receipt / enquiry text, open a `.txt` file, upload a **text-based PDF** (zero-dependency extractor in `server/lib/pdftext.js`) or upload a **photo** (PNG / JPG / WEBP / BMP; Windows built-in OCR via `server/lib/ocr.ps1`, or Tesseract on Linux/macOS when installed — the Dockerfile installs it — via `POST /api/documents/ocr`). The workspace tells the browser whether OCR is available (`capabilities.ocr` in `/api/state`): when OCR is available the photo upload is enabled; otherwise the UI explains photo OCR needs Windows or Tesseract and PDF/paste keeps working. Fields (type, vendor, ref, date, net, VAT, total, currency) are extracted, editable, saved to a table and exportable as CSV. OCR reads multi-label totals lines (`Net … VAT … Total …`) and mid-line invoice refs.
- **Demo video & proposal:** `public/demo.mp4` (49 s narrated screencast of the plumber demo, H.264 + AAC, karaoke captions burned in with bounce-in / bounce-out animation; ends on the dashboard with "Try it free for fourteen days." and no URL overlay), `public/demo.vtt` captions, `public/demo-poster.jpg`, and `public/lilanhq-pilot-proposal.pdf` (one-page A4 proposal). Static media is served with the right MIME type, `Accept-Ranges: bytes` and HTTP 206 Range support so video scrubs on every browser. The narration pronounces the brand "Lil-an HQ" (speech text `Lil-an HQ`, captions `LilanHQ`) and each scene's clicks are timed to the matching words.
- **Booking page (`/book`):** customers pick an open slot from your booking hours/days/slot length/minimum notice, choose a service, and confirm. Race-safe against double-booking; creates a booked lead, notification, draft, `.ics` download (`/api/book/ics/<leadId>`) and Google Calendar link.
- **Website enquiry form (`/enquiry`):** embeddable (`frame-ancestors *`), honeypot + rate limit (8 per 10 min per IP), `POST /api/intake`.
- **Realtime:** Server-Sent Events (`GET /api/events`, heartbeat 25s) refresh open dashboards instantly with a toast, desktop notification, sound ping and tab-title flash.
- **Alerts:** in-app bell, browser desktop notifications, **PWA + Web Push** (zero-dependency VAPID + aes128gcm in `server/lib/webpush.js`, manifest + service worker), optional **Twilio SMS**, and an **outbound webhook** (Zapier / Make / n8n) that fires JSON on every notification. Only real events ping: leads, bookings, new reviews, lead booked, quote accepted / declined.
- **Setup wizard & trade presets:** brand-new installs get a 5-step wizard (trade -> business details -> services & prices -> review link & booking hours -> done). Presets for Plumber, Electrician and Handyman fill voice, rules, review link and price list (`POST /api/settings/preset`, `PUT /api/catalogue`). Re-run it any time from Settings -> Setup wizard.
- **Staff accounts & roles:** owner adds staff / manager logins under Admin -> Staff accounts & roles (`/api/staff`). Roles: **staff** (use the modules; no settings/integrations/staff/backups), **manager** (also settings + sync), **owner** (everything, including staff, backups and credentials). Passwords are scrypt-hashed; pausing or deleting a login kills its sessions.
- **Backups:** automatic backup on boot and every `BACKUP_HOURS` into `DATA_DIR/backups/store-YYYYMMDDHHMMSS.json` (last 14 kept). Admin -> Backups: Backup now, Download, Restore (`/api/backup/now|list|restore|download`, owner only). Restoring keeps the current owner login. Settings -> **Export workspace (JSON)** downloads everything; **Import workspace (JSON)** (`POST /api/workspace/import`, owner/manager) restores it on the same or a new server while keeping the current login, connections and staff.
- **History:** activity log of approvals, status changes, review requests, quote follow-ups, saved documents and more; survives item deletion.

## Pages

| Path | Purpose |
| --- | --- |
| `/` | Landing page (pricing, modules, pilot agreement link, privacy link) |
| `/demo` | Public interactive demo (plumber preset, separate temp store, never touches real data) |
| `/app` | Dashboard (owner login required once an account exists) |
| `/login` | First-run account setup or sign-in |
| `/enquiry`, `/book` | Public customer form and booking page (embeddable) |
| `/quote/<id>` | Printable quote |
| `/privacy`, `/pilot` | Plain-English privacy note and one-page pilot agreement |

## Security

- Owner login with HttpOnly, SameSite=Lax, HMAC-signed session cookies (30 days, versioned per user so logout / password change invalidates old cookies). `/app` redirects to `/login` and every `/api/*` route except the public ones (health, auth, public-info, intake, book, book/ics, webhooks) returns 401 without a session.
- First-run `/api/auth/setup` requires `SETUP_TOKEN` whenever the server is not on loopback (auto-generated and printed in the log if unset). While a setup token is required and no owner account exists yet, `/app` redirects to `/login` and the workspace API returns 401 (`/demo` still works in its isolated store).
- Role enforcement server-side (`ownerOnly` = staff management, backups and workspace clear; `adminOnly` = settings, price list, integrations, webhooks, push subscriptions, workspace import). Cross-origin non-GET API calls are rejected by an Origin check, and requests marked `Sec-Fetch-Site: cross-site` are rejected too.
- Rate limits keyed by client (proxy headers trusted on loopback / `TRUST_PROXY`): website enquiries, bookings, login attempts (12 wrong passwords / 10 min), setup attempts, webhooks.
- Outbound requests are guarded against SSRF: webhook URLs and custom AI base URLs are checked on save (no localhost, no literal private/loopback/link-local/metadata IPs) and resolved before every request (DNS names pointing at private addresses are blocked; redirects are not followed for custom endpoints). `LHQ_ALLOW_PRIVATE_OUTBOUND=1` disables the guard for local development/tests only.
- Webhooks verify signatures: WhatsApp Cloud API and Meta (Instagram / Facebook) require `X-Hub-Signature-256` HMAC with the saved App Secret.
- Security headers: CSP (`frame-ancestors *` only for `/enquiry` and `/book`), `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options: DENY`, HSTS behind HTTPS.
- Secrets (AI key, Gmail client secret and OAuth tokens) are stored only in `store.json` under `DATA_DIR` and never returned by the API. `server/data/` is git-ignored — never share, zip or commit it.
- Public capability links (`/quote/<id>`, `/api/book/ics/<leadId>`) use full random UUIDs (not guessable short ids).
- Demo mode uses a separate temporary store per visitor (cookie `lhq_demo_sid`, `x-lhq-demo: 1` or `?demo=1` for scripts) and never reads or writes the real workspace. Demo stores reset when `/demo` is opened again and are evicted after 40 visitors. The demo is sandboxed: it cannot call webhooks, connect integrations, manage staff/backups, clear/import workspaces or save AI keys/custom endpoints, so visitors cannot trigger outbound requests from the server.

## Deploying online

See `deploy.md` (Render blueprint `render.yaml`, `Dockerfile`, `.env.example`, VPS steps, post-deploy checklist). `package.json` has `npm start` / `npm test` and no dependencies.

## Included replies vs AI-written replies

- **Included smart replies** (default, zero key): complete template replies for every module, shaped by tone, house rules, sign-off and business details. Every regenerate cycle has **10 distinct templates**: 10 per review rating (1-5), 10 per email category (booking, quote, complaint, question, general), 10 per lead temperature (hot, warm, cold), 10 lead follow-ups and 10 quote follow-up wordings ("Another wording"). Nothing leaves the server.
- **AI-written replies** (optional, Settings -> Advanced): use your own key from **Google Gemini, OpenAI, Anthropic Claude, Groq, OpenRouter, DeepSeek, Mistral or any OpenAI-compatible endpoint** (custom base URL). `server/lib/ai.js` dispatches the request in each provider's format; only the item being answered plus business name, tone, sign-off and house rules are sent to the provider you chose. If the AI errors or is rate-limited, smart replies step in automatically and the note says so.
- **Emailing quotes without a mail app:** every quote has **Open in Gmail** (opens Gmail web compose with the customer, subject and quote text filled in, in a new tab), **Copy email**, and — when Gmail is connected — **Send quote via Gmail** (`POST /api/quotes/:id/email`, which really sends the quote and marks a draft as sent with a follow-up reminder). Quote follow-ups and email replies have the same Open in Gmail / Copy options, so nothing depends on a desktop mail client being configured.

## Honest limits (v1)

- Gmail, enquiry form, booking, quotes, calendar (Google Calendar sync), staff roles, backups, PDF document extraction, phone push and the Gmail review bridge work today.
- Direct Google Business Profile sync / posting is fully coded but needs Google to approve Business Profile API access for the Cloud project.
- WhatsApp, Instagram and Facebook message intake need a Meta app (app review for IG/FB); quick links work without setup.
- SMS alerts and automatic missed-call text-backs need your own paid Twilio account. Photo OCR for documents works on Windows (built-in OCR) and on Linux/macOS with Tesseract installed (the Docker image includes it); text PDFs and pasting work on every platform.
- Public forms, booking page and phone push need the app hosted online (HTTPS) to reach customers.

## Files

```
server/server.js          HTTP server + API for all modules
server/lib/store.js       JSON file store, seed data, backups, presets hook, catalogue
server/lib/presets.js     Trade presets (plumber / electrician / handyman) + demo samples
server/lib/reply.js       Shared AI helper + review templates (10 per rating)
server/lib/ai.js          Multi-provider AI client (Gemini, OpenAI, Claude, Groq, OpenRouter, DeepSeek, Mistral, custom)
server/lib/emails.js      Email classification + reply templates/prompts
server/lib/leads.js       Temperature scoring + lead reply/follow-up templates/prompts
server/lib/quotes.js      Quote builder + printable quote document
server/lib/documents.js   Invoice/receipt/enquiry extraction + AI JSON parsing
server/lib/pdftext.js     Zero-dependency PDF text extractor (text-based PDFs)
server/lib/ocr.ps1        Windows built-in OCR for document photos (called by /api/documents/ocr)
server/lib/gmail.js       Gmail OAuth2 + REST API client
server/lib/gcal.js        Google Calendar API helper
server/lib/gbp.js         Google Business Profile (reviews) API helper
server/lib/auth.js        Password hashing + signed session cookies
server/lib/booking.js     Booking slots, .ics and Google Calendar links
server/lib/webpush.js     Zero-dependency VAPID + aes128gcm Web Push
public/index.html         Landing page
public/app.html           Dashboard (Today, Reviews, Emails, Leads, Quotes, Calendar, Documents, History, Settings, Admin)
public/enquiry.html       Public website enquiry form (/enquiry, embeddable)
public/book.html          Public online booking page (/book, embeddable)
public/login.html         Sign in / first-run account setup (/login)
public/privacy.html       Privacy note (/privacy)
public/pilot.html         Pilot agreement (/pilot)
public/manifest.webmanifest + sw.js + icon-192.png + icon-512.png   PWA + push service worker
tests/api.test.mjs        Review + shared tests
tests/modules.test.mjs    Unit + API tests for the other modules
package.json              npm start / npm test (no dependencies)
Dockerfile, render.yaml, .env.example, deploy.md   Hosting prep
sales/pilot-outreach.md   Cold email, WhatsApp/DM and phone scripts, objection answers, where to find local trades
sales/pilot-onboarding.md Client go-live checklist for the operator (message-based setup steps, connections, testing, follow-up)
sales/demo-script.md      5-minute live demo script (what to click, what to say, what not to promise)
start.cmd                 Windows launcher
```

## Tests

```
node --test tests/api.test.mjs tests/modules.test.mjs
```
