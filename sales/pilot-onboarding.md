# LilanHQ — client go-live checklist (for you, the operator)

Use this for every pilot client. Total time: ~30–45 minutes on a call. Never share your own `store.json`.

## Before the call
- [ ] Send the demo link (https://lilanhq.onrender.com/demo) and pilot agreement (https://lilanhq.onrender.com/pilot) a day before.
- [ ] Ask for: business name, phone, address/service area, top 8 services with prices, Google review link (Google Maps → Share → Write a review), booking hours.
- [ ] Decide where their instance runs (see `deploy.md`):
  - **Pilot on your PC (free):** local server + Cloudflare quick tunnel; the URL is written to `C:\Users\lilan\.t3\tools\lhq\url.txt`. Keep the PC on during the pilot.
  - **Paid client:** Render Starter + 1 GB disk (render.yaml) or any VPS — set `DATA_DIR`, `HOST=0.0.0.0`, `SETUP_TOKEN` (long random string), HTTPS.
- [ ] Generate a fresh `SETUP_TOKEN` for their instance and keep it private.

## On the call
1. [ ] Open their `/login` → **Create your login** with their email, a password they choose, and the setup token (only needed on hosted/proxied instances).
2. [ ] First-run wizard: pick their trade (Plumber / Electrician / Handyman / Something else) → business details → services & prices (one per line, `Service | price`) → review link + booking hours → Finish.
3. [ ] **Admin → Go-live checklist** (aim for 6–7 / 7):
   - [ ] Business voice: tone, sign-off, house rules (keep rules short and specific: prices, apologies, words to avoid).
   - [ ] Price list checked against what they actually charge.
   - [ ] Gmail: Admin → Connections → Gmail → save Client ID + secret → Connect Gmail → approve on Google. Remind them to turn off background auto-sync if they get too many pings, or keep it on.
   - [ ] Google Calendar: Calendar tab → Connect Google Calendar (Google Calendar API must be enabled in the Google Cloud project).
   - [ ] Review link tested (Leads → a booked lead → Ask for a review).
   - [ ] Share links: Leads → **Enquiry form** → copy the form link, the embed code and the booking link → put on their website / Google Business Profile / Instagram bio.
   - [ ] Phone push: on their phone open the site → bell → Enable phone push alerts (install to home screen on iPhone).
4. [ ] Send a real test: submit the enquiry form from your phone, make a test booking, add a pasted review → approve the reply → show it in History.
5. [ ] Walk through **Today**: Reply now / Chase / Finish. Explain: nothing sends without their click.
6. [ ] Show **Admin → Backups** (Backup now / Download / Restore) and **Export workspace (JSON)** in Settings.
7. [ ] Agree the check-in day (day 3 and day 10) and how they reach you (WhatsApp/email).

## After the call
- [ ] Save a copy of their `store.json` backup somewhere safe (it contains their tokens — never share).
- [ ] Add them to your pilot tracker: business, contact, start date, end date, weekly check-in dates, feedback notes.
- [ ] Day 13: ask for feedback + testimonial + whether they want to continue (then send the paid plan details).
- [ ] If they continue: move them to paid hosting (Render Starter + disk), update the links, and confirm the payment arrangement with their parent/guardian if needed.
