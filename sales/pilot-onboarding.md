# LilanHQ — client go-live checklist (for you, the operator)

Use this for every pilot client. Everything is done **over WhatsApp or email - no calls needed**. Total setup time: ~30-45 minutes once they send their details. Never share your own `store.json`.

## 1. First message after they say yes

The `/apply` form only asks **3 things** (name, business name, WhatsApp or email) - you ask the rest personally, so the client never fills in a long form. Once they apply or reply yes, send the demo link, pilot agreement and privacy note, then ask these 5 questions in one message:

1. Business name, phone number, address / service area
2. Your top 8 services and prices (one per line: `Service | price`)
3. Your Google review link (Google Maps → your business → Share → Write a review)
4. Opening hours / which days customers can book, and how long a slot is
5. The email you want to use for the owner login

Also ask: "Is there anything you never want replies to say? (prices, discounts, wording)" — that becomes their house rules.

## 2. Set up their instance

- Decide where it runs (see `deploy.md`):
  - **Pilot on your PC (free):** local server + Cloudflare quick tunnel; the URL is written to `C:\Users\lilan\.t3\tools\lhq\url.txt`. Keep the PC on during the pilot.
  - **Paid client:** Render Starter + 1 GB disk (render.yaml) or any VPS — set `DATA_DIR`, `HOST=0.0.0.0`, `SETUP_TOKEN` (long random string), HTTPS.
- Generate a fresh `SETUP_TOKEN` for their instance and keep it private.
- Open their `/login` → **Create your login** with their email and a temporary password they can change, plus the setup token (only needed on hosted/proxied instances).
- First-run wizard: pick their trade (Plumber / Electrician / Handyman / Something else) → business details → services & prices (one per line, `Service | price`) → review link + booking hours → Finish.

## 3. Finish the Admin → Go-live checklist (aim for 6–7 / 7)

- [ ] Business voice: tone, sign-off, house rules from their answer.
- [ ] Price list checked against what they actually charge.
- [ ] Gmail: Admin → Connections → Gmail → save Client ID + secret → Connect Gmail. (If they're not comfortable connecting Gmail yet, everything else still works — paste-in and the website form cover it.) Suggest turning background auto-sync off if they get too many pings.
- [ ] Google Calendar: Calendar tab → Connect Google Calendar (Google Calendar API must be enabled in the Google Cloud project).
- [ ] Review link tested (Leads → a booked lead → Ask for a review).
- [ ] Share links: Leads → **Enquiry form** → copy the form link, the embed code and the booking link → put on their website / Google Business Profile / Instagram bio. Press **Mark links as shared** in that modal so the checklist ticks.
- [ ] Phone push: on their phone open the site → bell → Enable phone push alerts (install to home screen on iPhone).

## 4. Test it before handing over

- Submit the enquiry form from your phone → it appears in Leads with a draft.
- Make a test booking → it shows in Calendar and Leads.
- Add a pasted review → approve the reply → it shows in History.
- Then delete the test leads/bookings if you don't want them in their workspace (or use **Start fresh** if it's a brand-new workspace).

## 5. Hand over (by message)

Send one WhatsApp/email with:
1. Their link (e.g. `https://their-name.onrender.com` or the tunnel URL) and their login email + password.
2. The 3 things to try first: **Today** (Reply now), **Leads → Log missed call**, **Quotes → New quote → Send via Gmail**.
3. A reminder: nothing sends without their click; **Settings → Export workspace** and **Admin → Backups** are their safety net.
4. Ask them to reply with any questions — "no calls needed, just message me."

## 6. After handover

- [ ] Save a copy of their `store.json` backup somewhere safe (it contains their tokens — never share).
- [ ] Add them to your pilot tracker: business, contact, start date, end date, check-in dates, feedback notes.
- [ ] Check in by message on day 3 and day 10 ("How's it going? Anything you'd change?").
- [ ] Day 13: ask for feedback + a short testimonial + whether they want to continue (then send the paid plan details).
- [ ] If they continue: move them to paid hosting (Render Starter + disk), update the links, and confirm the payment arrangement with their parent/guardian if needed.
