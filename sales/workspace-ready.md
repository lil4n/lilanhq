# LilanHQ — “Your workspace is ready” handover pack

Use this when a pilot client says yes. You configure everything yourself (from their answers to the 5 questions); the client only has to connect accounts only they can authorise: **Connect Gmail → Allow**, optionally **Google Calendar**, and if they want them - **Instagram / Facebook Messenger** (Meta app + webhook) and **WhatsApp / Twilio SMS**. None of those are required for the workspace to work; the enquiry form and booking page cover messages without any connection.

## 1. Your setup checklist (operator)

1. **Hosting:** put their workspace on persistent hosting (Render Starter + Disk, ~$7/mo, or your VPS) — not the free instance (it resets on sleep/redeploy). Run with `BOOTSTRAP_PRESET` unset for a real client; create the owner with `SETUP_TOKEN`.
2. **Owner login:** their email + a temporary password they change after first login.
3. **Settings → Business voice:** business name, phone, business email, address, tone, signature, rules, currency, Google review link, **logo** (upload), payment link + deposit % (if they have one).
4. **Price list:** add their real services and prices (editable inline; they can add more in New quote/invoice).
5. **Booking hours:** open/close time, slot length, days, notice hours.
6. **Connections → Gmail:** add their Gmail as a test user on the Google Cloud OAuth client (or help them paste their own Client ID/secret); then they click **Connect Gmail → sign in → Allow**.
7. **Google Calendar (optional):** same one-click connect from Admin.
8. **Go-live checklist (Admin):** business voice ✓, services ✓, Gmail ✓, Calendar ✓, review link ✓, share enquiry form + booking link ✓, phone push ✓, invoice made ✓.
9. **Test with their data:** paste one real review, one email, make one quote → accept it yourself on the public link → mark the invoice paid → request a review. Delete the test items.
10. **Send them the handover message below** (WhatsApp or email).

## 2. Handover message (copy, fill the [brackets])

> Hi [First name] — your LilanHQ workspace is ready 🎉
>
> **Your login:** [https://their-link] — email `[email]`, temporary password `[password]` (please change it in Settings → Admin → Account after you sign in).
>
> **Your links:**
> • Enquiry form (for your website/Instagram bio): `[https://their-link/enquiry]`
> • Booking page: `[https://their-link/book]`
>
> **2-minute setup for you:**
> 1. Sign in, then open **Admin → Connections → Gmail** and click **Connect Gmail** → sign in with your Google account → **Allow**. That's it — replies will now go out from your own Gmail.
> 2. (Optional) Click **Connect Google Calendar** on the same page so bookings sync to your calendar.
> 3. Open **Settings** and check your prices, hours and signature — everything is editable.
>
> **3 things to try first:**
> 1. **Today → Reply now:** approve one review or email reply.
> 2. **Leads → Log missed call:** type a missed number, then copy / send the text-back.
> 3. **Quotes → New quote:** make one for a real job — the customer can sign and accept it on the link, and the invoice is created for you.
>
> Anything you want changed, just message me here — no calls needed. Week 1 check-in on [day].
>
> — Lilan

## 3. Day-3 check-in (copy)

> Hi [First name], how's the first few days going? Quick one: did the Gmail connect go through okay? If anything looks off or you want your prices/voice tweaked, tell me here and I'll sort it for you.

## 4. Day-10 check-in (copy)

> Hi [First name] — 10 days in! Two quick questions: 1) what's saving you the most time so far? 2) anything you'd change before the pilot ends on [date]? And if you're happy, a couple of lines I can quote as a testimonial would mean a lot (I'll only use your first name + trade if you prefer).

## 5. End-of-pilot message (copy)

> Hi [First name] — your 14-day pilot finishes on [date]. If you want to carry on it's €99 setup + €49/month solo (or €79/month for up to 5 staff), and as one of the first 3 pilots you keep the founding offer: the €99 setup fee is waived and it's €29/month for 3 months, then €49/month. No auto-charge — just reply yes and I'll send the details. If not, I'll export your data into a JSON backup and close the workspace whenever you're ready.

## 6. If they ask for something you don't have yet

| Ask | Reply |
|---|---|
| “Does it answer phone calls?” | “No — it doesn't answer live calls. It turns missed calls into ready-to-send text-backs (and can send them automatically if you connect your own Twilio number).” |
| “Can my staff use it?” | “Yes — Team plan has up to 5 staff logins. Staff can use Today, Reviews, Emails, Leads, Quotes, Invoices, Customers, Calendar and Documents; only the owner sees settings, connections, staff and backups.” |
| “Can I have my own domain?” | “Yes — optional, you pay the registrar directly (usually €10–15/year) and I point it at your workspace.” |
| “What if Google disconnects?” | “While the Google app is in testing mode Google can occasionally ask you to reconnect — one click in Admin. Everything else keeps working, and reviews/documents can always be pasted in.” |
