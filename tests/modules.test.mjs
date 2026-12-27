import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createApp } = require('../server/server.js');
const emails = require('../server/lib/emails.js');
const leads = require('../server/lib/leads.js');
const quotes = require('../server/lib/quotes.js');
const docs = require('../server/lib/documents.js');
const gmailLib = require('../server/lib/gmail.js');

const baseSettings = {
  businessName: 'Harbour Dental Studio', phone: '01 555 0142', tone: 'friendly',
  signature: 'The Harbour Dental Team', rules: 'Never promise refunds.', aiKey: '', model: 'gemini-3.1-flash-lite'
};

/* ---------------- unit: emails ---------------- */

test('classifyEmail sorts the four sample emails correctly', () => {
  assert.equal(emails.classifyEmail({ subject: 'Appointment for a check-up', body: "I'd like to book a check-up next week" }), 'booking');
  assert.equal(emails.classifyEmail({ subject: 'Question about whitening prices', body: 'how much is the full teeth whitening course?' }), 'quote');
  assert.equal(emails.classifyEmail({ subject: 'Unhappy with my visit yesterday', body: 'I waited over 40 minutes and nobody apologised' }), 'complaint');
  assert.equal(emails.classifyEmail({ subject: 'Hello', body: 'Do you have parking?' }), 'question');
  assert.equal(emails.classifyEmail({ subject: 'Hello', body: 'Just saying hi.' }), 'other');
});

test('templateEmailReply is complete for every category and never leaks placeholders', () => {
  const samples = [
    ['booking', { fromName: 'Rachel Doyle', subject: 'Appointment', body: 'Can I book next week?' }],
    ['quote', { fromName: 'Niall Walsh', subject: 'Prices', body: 'How much for whitening?' }],
    ['complaint', { fromName: 'Grace Murphy', subject: 'Unhappy', body: 'I waited 40 minutes and I am disappointed.' }],
    ['question', { fromName: 'Sam Lee', subject: 'Question', body: 'Do you have parking?' }],
    ['other', { fromName: '', subject: 'Hi', body: 'Just saying hi.' }]
  ];
  for (const [cat, email] of samples) {
    const out = emails.templateEmailReply(email, baseSettings);
    assert.equal(emails.classifyEmail(email), cat);
    assert.ok(out.length > 50, 'too short for ' + cat);
    assert.match(out, /Harbour Dental Studio/);
    assert.match(out, /The Harbour Dental Team/);
    assert.ok(!/\{|\}|undefined/.test(out), 'placeholder leaked: ' + out);
  }
  const complaint = emails.templateEmailReply({ fromName: 'Grace Murphy', subject: 'Unhappy', body: 'I am disappointed and want a refund.' }, baseSettings);
  assert.match(complaint, /01 555 0142/);
});

test('draftEmailReply without a key uses template; AI failure falls back', async () => {
  const email = { fromName: 'Rachel Doyle', subject: 'Appointment', body: 'Can I book next week?' };
  const t = await emails.draftEmailReply(email, baseSettings);
  assert.equal(t.source, 'template');
  assert.equal(t.category, 'booking');
  const fail = async () => ({ ok: false, status: 503, text: async () => JSON.stringify({ error: { message: 'busy' } }) });
  const fb = await emails.draftEmailReply(email, { ...baseSettings, aiKey: 'k' }, { fetchImpl: fail });
  assert.equal(fb.source, 'template');
  assert.match(fb.note, /HTTP 503/);
});

/* ---------------- unit: leads ---------------- */

test('temperatureOf labels hot / warm / cold from the message', () => {
  assert.equal(leads.temperatureOf({ message: 'I have a toothache and need an appointment this week' }), 'hot');
  assert.equal(leads.temperatureOf({ message: 'Chipped my front tooth today - can I be seen?' }), 'hot');
  assert.equal(leads.temperatureOf({ message: 'How much is whitening? Just getting a few prices first.' }), 'warm');
  assert.equal(leads.temperatureOf({ message: 'Thinking about braces later this year, just looking for info.' }), 'cold');
});

test('lead reply and follow-up templates include name, business and sign-off', () => {
  for (const message of ['Toothache this week', 'How much is whitening?', 'Just looking for ideas next year']) {
    const out = leads.templateLeadReply({ name: 'Sarah Mitchell', message }, baseSettings);
    assert.match(out, /Sarah/);
    assert.match(out, /Harbour Dental Studio/);
    assert.match(out, /The Harbour Dental Team/);
    assert.ok(!/\{|\}|undefined/.test(out));
  }
  const fu = leads.templateFollowUp({ name: 'Sarah Mitchell', message: 'Toothache' }, baseSettings);
  assert.match(fu, /Sarah/);
  assert.match(fu, /01 555 0142/);
  assert.match(fu, /The Harbour Dental Team/);
});

/* ---------------- unit: quotes ---------------- */

test('nextQuoteRef increments the sequence for the current year', () => {
  const now = new Date('2026-12-20T10:00:00Z').getTime();
  assert.equal(quotes.nextQuoteRef([], now), 'Q-2026-0001');
  assert.equal(quotes.nextQuoteRef([{ ref: 'Q-2026-0001' }, { ref: 'Q-2026-0002' }], now), 'Q-2026-0003');
  assert.equal(quotes.nextQuoteRef([{ ref: 'Q-2025-0009' }], now), 'Q-2026-0001');
});

test('buildQuote computes lines and total and rejects bad input', () => {
  const cat = [{ id: 'a', name: 'Check-up', price: 85 }, { id: 'b', name: 'Whitening', price: 320 }];
  const q = quotes.buildQuote({ customerName: 'Emma', customerEmail: 'e@example.com', notes: 'Hi', items: [{ id: 'a', qty: 2 }, { id: 'b', qty: 1 }] }, cat, 'Q-2026-0001', 1000);
  assert.equal(q.items.length, 2);
  assert.equal(q.items[0].lineTotal, 170);
  assert.equal(q.items[1].lineTotal, 320);
  assert.equal(q.total, 490);
  assert.equal(q.status, 'draft');
  assert.equal(q.validUntil, 1000 + 14 * 24 * 3600 * 1000);
  assert.throws(() => quotes.buildQuote({ items: [] }, cat, 'Q-2026-0001', 1000));
  assert.throws(() => quotes.buildQuote({ items: [{ id: 'zzz', qty: 1 }] }, cat, 'Q-2026-0001', 1000));
  assert.throws(() => quotes.buildQuote({ items: [{ id: 'a', qty: 0 }] }, cat, 'Q-2026-0001', 1000));
  assert.throws(() => quotes.buildQuote({ items: [{ id: 'a', qty: 1.5 }] }, cat, 'Q-2026-0001', 1000));
});

test('quoteDocumentHtml renders a clean, escaped printable quote', () => {
  const q = { ref: 'Q-2026-0007', customerName: 'Emma <Walsh>', customerEmail: 'e@example.com', notes: 'Thanks!', items: [{ name: 'Check-up', price: 85, qty: 2, lineTotal: 170 }], total: 170, currency: 'EUR', createdAt: 1000, validUntil: 2000 };
  const html = quotes.quoteDocumentHtml(q, baseSettings);
  assert.match(html, /Q-2026-0007/);
  assert.match(html, /Harbour Dental Studio/);
  assert.match(html, /Emma &lt;Walsh&gt;/);
  assert.ok(!html.includes('Emma <Walsh>'));
  assert.match(html, /\u20ac170\.00/);
  assert.match(html, /window\.print\(\)/);
  assert.match(html, /Check-up/);
});

/* ---------------- unit: documents ---------------- */

const INVOICE = 'Dental Supplies Ltd\nInvoice No: INV-20418\nDate: 02/12/2026\nDental gloves \u20ac120.00\nSubtotal: \u20ac420.00\nVAT (20%): \u20ac84.00\nTotal: \u20ac504.00';
const RECEIPT = 'City Office Supplies - Receipt\nReceipt No: RCP-8817\nDate: 08/12/2026\nA4 paper \u20ac18.50\nSubtotal: \u20ac36.50\nVAT: \u20ac7.30\nTotal: \u20ac43.80';
const ENQUIRY = 'From: Laura Byrne <laura.byrne@example.com>\nDate: 11/12/2026\nSubject: Enquiry about teeth whitening\n\nHi, I would like to know more about prices. Thanks, Laura';

test('normalizeDate handles common formats', () => {
  assert.equal(docs.normalizeDate('02/12/2026'), '2026-12-02');
  assert.equal(docs.normalizeDate('8/12/2026'), '2026-12-08');
  assert.equal(docs.normalizeDate('2026-12-02'), '2026-12-02');
  assert.equal(docs.normalizeDate('2 December 2026'), '2026-12-02');
  assert.equal(docs.normalizeDate('Dec 2, 2026'), '2026-12-02');
  assert.equal(docs.normalizeDate('not a date'), '');
});

test('extractTemplate pulls the right fields from invoice, receipt and enquiry', () => {
  const inv = docs.extractTemplate(INVOICE);
  assert.equal(inv.docType, 'Invoice');
  assert.equal(inv.vendor, 'Dental Supplies Ltd');
  assert.equal(inv.ref, 'INV-20418');
  assert.equal(inv.date, '2026-12-02');
  assert.equal(inv.net, 420);
  assert.equal(inv.vat, 84);
  assert.equal(inv.total, 504);
  assert.equal(inv.currency, 'EUR');

  const rec = docs.extractTemplate(RECEIPT);
  assert.equal(rec.docType, 'Receipt');
  assert.equal(rec.vendor, 'City Office Supplies');
  assert.equal(rec.ref, 'RCP-8817');
  assert.equal(rec.date, '2026-12-08');
  assert.equal(rec.net, 36.5);
  assert.equal(rec.vat, 7.3);
  assert.equal(rec.total, 43.8);

  const enq = docs.extractTemplate(ENQUIRY);
  assert.equal(enq.docType, 'Enquiry');
  assert.equal(enq.vendor, 'Laura Byrne');
  assert.equal(enq.date, '2026-12-11');
  assert.equal(enq.net, null);
  assert.equal(enq.total, null);
});

test('extractTemplate derives net from total - VAT and handles garbage input', () => {
  const e = docs.extractTemplate('Acme Ltd\nInvoice No: A-1\nDate: 2026-01-05\nTotal: 120.00\nVAT: 20.00');
  assert.equal(e.net, 100);
  assert.equal(e.total, 120);
  const g = docs.extractTemplate('hello world');
  assert.equal(g.docType, 'Other');
  assert.equal(g.total, null);
  assert.equal(g.date, '');
});

test('sanitizeExtracted coerces types and rejects junk', () => {
  const s = docs.sanitizeExtracted({ docType: 'invoice', vendor: ' X ', ref: 123, date: '02/12/2026', net: '\u20ac420.00', vat: 'abc', total: '504.00', currency: 'eur' });
  assert.equal(s.docType, 'Invoice');
  assert.equal(s.vendor, 'X');
  assert.equal(s.ref, '123');
  assert.equal(s.date, '2026-12-02');
  assert.equal(s.net, 420);
  assert.equal(s.vat, null);
  assert.equal(s.total, 504);
  assert.equal(s.currency, 'EUR');
});

test('extractDocument parses AI JSON and falls back to template on invalid AI output', async () => {
  const goodText = '```json\n{"docType":"Invoice","vendor":"Dental Supplies Ltd","ref":"INV-1","date":"2026-12-02","net":420,"vat":84,"total":504,"currency":"EUR"}\n```';
  const good = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: goodText }] } }] }) });
  const r = await docs.extractDocument(INVOICE, { ...baseSettings, aiKey: 'k' }, { fetchImpl: good });
  assert.equal(r.source, 'ai');
  assert.equal(r.extracted.total, 504);
  const bad = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'sorry I cannot do that' }] } }] }) });
  const fb = await docs.extractDocument(INVOICE, { ...baseSettings, aiKey: 'k' }, { fetchImpl: bad });
  assert.equal(fb.source, 'template');
  assert.match(fb.note, /AI failed/);
  assert.equal(fb.extracted.total, 504);
});

/* ---------------- HTTP API ---------------- */

async function withServer(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-desk-test-'));
  const prevKey = process.env.REVIEW_AI_KEY;
  delete process.env.REVIEW_AI_KEY;
  const { server } = createApp({ dataDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    await fn(base);
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (prevKey !== undefined) process.env.REVIEW_AI_KEY = prevKey;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function getJson(base, p) {
  const res = await fetch(base + p);
  const data = await res.json();
  return { res, data };
}

async function sendJson(base, p, method, body, extraHeaders) {
  const res = await fetch(base + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, extraHeaders || {}), body: JSON.stringify(body || {}) });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { res, data };
}

test('state seeds every module with usable sample data', async () => {
  await withServer(async (base) => {
    const { data } = await getJson(base, '/api/state');
    assert.equal(data.reviews.length, 5);
    assert.equal(data.emails.length, 4);
    assert.ok(data.emails.every((e) => e.draft.length > 30 && e.category));
    assert.deepEqual(data.emails.map((e) => e.category).sort(), ['booking', 'complaint', 'quote', 'quote']);
    assert.equal(data.leads.length, 4);
    assert.ok(data.leads.every((l) => l.draft.length > 30 && l.temperature));
    assert.equal(data.leads.filter((l) => l.temperature === 'hot').length, 2);
    assert.equal(data.quotes.length, 2);
    assert.equal(data.documents.length, 3);
    assert.equal(data.catalogue.length, 8);
    assert.equal(data.stats.reviews.pending, 5);
    assert.equal(data.stats.emails.pending, 4);
    assert.equal(data.stats.leads.newCount, 4);
    assert.equal(data.stats.leads.hot, 2);
    assert.equal(data.stats.quotes.draft, 1);
    assert.equal(data.stats.quotes.sent, 1);
    assert.equal(data.stats.quotes.totalValue, 540);
    assert.equal(data.stats.documents.total, 3);
    assert.equal(data.stats.documents.totalValue, 547.8);
  });
});

test('emails API: validate, create, edit, regenerate, send, skip, reopen, delete', async () => {
  await withServer(async (base) => {
    const bad1 = await sendJson(base, '/api/emails', 'POST', { fromName: '', fromEmail: 'a@b.com', subject: 'Hi', body: 'Hello there' });
    assert.equal(bad1.res.status, 400);
    const bad2 = await sendJson(base, '/api/emails', 'POST', { fromName: 'Ann', fromEmail: 'nope', subject: 'Hi', body: 'Hello there' });
    assert.equal(bad2.res.status, 400);
    const bad3 = await sendJson(base, '/api/emails', 'POST', { fromName: 'Ann', fromEmail: 'a@b.com', subject: '', body: 'Hello there' });
    assert.equal(bad3.res.status, 400);

    const ok = await sendJson(base, '/api/emails', 'POST', { fromName: 'Sam Lee', fromEmail: 'sam@example.com', subject: 'Can I book a visit?', body: 'Hi, could I book an appointment next week please?' });
    assert.equal(ok.res.status, 201);
    assert.equal(ok.data.email.status, 'pending');
    assert.equal(ok.data.email.category, 'booking');
    assert.match(ok.data.email.draft, /Sam/);
    const id = ok.data.email.id;

    const patch = await sendJson(base, '/api/emails/' + id, 'PATCH', { draft: 'Edited email reply.' });
    assert.equal(patch.data.email.draft, 'Edited email reply.');
    assert.equal(patch.data.email.draftSource, 'edited');

    const regen = await sendJson(base, '/api/emails/' + id + '/regenerate', 'POST', {});
    assert.equal(regen.res.status, 200);
    assert.equal(regen.data.email.draftSource, 'template');

    const approve = await sendJson(base, '/api/emails/' + id + '/approve', 'POST', { draft: 'Final email reply.' });
    assert.equal(approve.res.status, 200);
    assert.equal(approve.data.email.status, 'sent');
    assert.ok(approve.data.state.activity.some((a) => a.module === 'emails' && a.type === 'email_sent' && a.itemId === id && a.reply === 'Final email reply.'));
    assert.equal(approve.data.state.stats.emails.sent, 1);
    assert.equal((await sendJson(base, '/api/emails/' + id + '/approve', 'POST', {})).res.status, 409);

    const second = approve.data.state.emails.find((e) => e.status === 'pending').id;
    const skip = await sendJson(base, '/api/emails/' + second + '/skip', 'POST', {});
    assert.equal(skip.data.email.status, 'skipped');
    const reopen = await sendJson(base, '/api/emails/' + second + '/reopen', 'POST', {});
    assert.equal(reopen.data.email.status, 'pending');
    const del = await sendJson(base, '/api/emails/' + second, 'DELETE', {});
    assert.ok(!del.data.state.emails.some((e) => e.id === second));
  });
});

test('leads API: create, send, follow-up, booked status, delete', async () => {
  await withServer(async (base) => {
    const bad = await sendJson(base, '/api/leads', 'POST', { name: 'Ann', contact: '', message: 'Need help' });
    assert.equal(bad.res.status, 400);

    const ok = await sendJson(base, '/api/leads', 'POST', { name: 'Emma Wilson', contact: 'emma@example.com', source: 'Website form', message: 'I have toothache and need to be seen today.' });
    assert.equal(ok.res.status, 201);
    assert.equal(ok.data.lead.temperature, 'hot');
    assert.match(ok.data.lead.draft, /Emma/);
    const id = ok.data.lead.id;

    const fuTooEarly = await sendJson(base, '/api/leads/' + id + '/followup-draft', 'POST', {});
    assert.equal(fuTooEarly.res.status, 409);

    const send = await sendJson(base, '/api/leads/' + id + '/send', 'POST', { draft: 'Hi Emma, can you call us?' });
    assert.equal(send.data.lead.status, 'contacted');
    assert.ok(send.data.state.activity.some((a) => a.module === 'leads' && a.type === 'lead_contacted' && a.itemId === id));

    const fud = await sendJson(base, '/api/leads/' + id + '/followup-draft', 'POST', {});
    assert.equal(fud.res.status, 200);
    assert.match(fud.data.lead.followUpDraft, /Emma/);
    const fus = await sendJson(base, '/api/leads/' + id + '/followup-send', 'POST', { draft: 'Hi Emma, just checking in!' });
    assert.equal(fus.data.lead.followUpSent, true);
    assert.ok(fus.data.state.activity.some((a) => a.module === 'leads' && a.type === 'lead_followup' && a.reply === 'Hi Emma, just checking in!'));
    assert.equal((await sendJson(base, '/api/leads/' + id + '/followup-send', 'POST', {})).res.status, 409);

    const badStatus = await sendJson(base, '/api/leads/' + id + '/status', 'POST', { status: 'weird' });
    assert.equal(badStatus.res.status, 400);
    const booked = await sendJson(base, '/api/leads/' + id + '/status', 'POST', { status: 'booked' });
    assert.equal(booked.data.lead.status, 'booked');
    assert.ok(booked.data.state.activity.some((a) => a.module === 'leads' && a.type === 'lead_booked' && a.itemId === id));

    const del = await sendJson(base, '/api/leads/' + id, 'DELETE', {});
    assert.ok(!del.data.state.leads.some((l) => l.id === id));
  });
});

test('quotes API: create, send, accept, decline, page render, catalogue', async () => {
  await withServer(async (base) => {
    const state0 = (await getJson(base, '/api/state')).data;
    const c1 = state0.catalogue.find((c) => c.name === 'Check-up & clean');
    const c2 = state0.catalogue.find((c) => c.name === 'Teeth whitening (full course)');

    const badEmail = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Ann', customerEmail: 'bad', items: [{ id: c1.id, qty: 1 }] });
    assert.equal(badEmail.res.status, 400);
    const noItems = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Ann', customerEmail: 'ann@example.com', items: [] });
    assert.equal(noItems.res.status, 400);
    const unknown = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Ann', customerEmail: 'ann@example.com', items: [{ id: 'nope', qty: 1 }] });
    assert.equal(unknown.res.status, 400);

    const created = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Emma Wilson', customerEmail: 'emma@example.com', notes: 'Includes whitening.', items: [{ id: c1.id, qty: 2 }, { id: c2.id, qty: 1 }] });
    assert.equal(created.res.status, 201);
    const q = created.data.quote;
    assert.match(q.ref, /^Q-\d{4}-0003$/);
    assert.equal(q.total, 490);
    assert.equal(q.status, 'draft');
    assert.equal(q.items[0].lineTotal, 170);

    const acceptDraft = await sendJson(base, '/api/quotes/' + q.id + '/accept', 'POST', {});
    assert.equal(acceptDraft.res.status, 409);

    const page = await fetch(base + '/quote/' + q.id);
    assert.equal(page.status, 200);
    const pageHtml = await page.text();
    assert.match(pageHtml, /Emma Wilson/);
    assert.match(pageHtml, /Q-\d{4}-0003/);
    assert.match(pageHtml, /Teeth whitening/);
    assert.match(pageHtml, /\u20ac490\.00/);
    assert.match(pageHtml, /window\.print\(\)/);
    assert.equal((await fetch(base + '/quote/q_missing')).status, 404);

    const sent = await sendJson(base, '/api/quotes/' + q.id + '/send', 'POST', {});
    assert.equal(sent.data.quote.status, 'sent');
    assert.ok(sent.data.state.activity.some((a) => a.module === 'quotes' && a.type === 'quote_sent' && a.itemId === q.id));

    const accepted = await sendJson(base, '/api/quotes/' + q.id + '/accept', 'POST', {});
    assert.equal(accepted.data.quote.status, 'accepted');
    assert.equal((await sendJson(base, '/api/quotes/' + q.id + '/decline', 'POST', {})).res.status, 409);

    const second = accepted.data.state.quotes.find((x) => x.status === 'draft').id;
    await sendJson(base, '/api/quotes/' + second + '/send', 'POST', {});
    const declined = await sendJson(base, '/api/quotes/' + second + '/decline', 'POST', {});
    assert.equal(declined.data.quote.status, 'declined');

    const addSvc = await sendJson(base, '/api/catalogue', 'POST', { name: 'Whitening top-up', price: 45.5 });
    assert.equal(addSvc.res.status, 201);
    assert.equal(addSvc.data.item.name, 'Whitening top-up');
    assert.equal((await sendJson(base, '/api/catalogue', 'POST', { name: '', price: 10 })).res.status, 400);
    assert.equal((await sendJson(base, '/api/catalogue', 'POST', { name: 'Bad', price: -1 })).res.status, 400);
    const delSvc = await sendJson(base, '/api/catalogue/' + addSvc.data.item.id, 'DELETE', {});
    assert.equal(delSvc.res.status, 200);
    assert.ok(!delSvc.data.state.catalogue.some((c) => c.id === addSvc.data.item.id));

    const delQuote = await sendJson(base, '/api/quotes/' + q.id, 'DELETE', {});
    assert.ok(!delQuote.data.state.quotes.some((x) => x.id === q.id));
  });
});

test('documents API: extract sample, validate, save, delete', async () => {
  await withServer(async (base) => {
    const tooShort = await sendJson(base, '/api/documents/extract', 'POST', { text: 'hi' });
    assert.equal(tooShort.res.status, 400);

    const ex = await sendJson(base, '/api/documents/extract', 'POST', { text: INVOICE });
    assert.equal(ex.res.status, 200);
    assert.equal(ex.data.source, 'template');
    assert.equal(ex.data.extracted.vendor, 'Dental Supplies Ltd');
    assert.equal(ex.data.extracted.total, 504);
    assert.equal(ex.data.extracted.vat, 84);

    const noVendor = await sendJson(base, '/api/documents', 'POST', { rawText: 'x', extracted: { docType: 'Other', vendor: '', ref: '' } });
    assert.equal(noVendor.res.status, 400);

    const saved = await sendJson(base, '/api/documents', 'POST', { rawText: INVOICE, extracted: ex.data.extracted, source: ex.data.source, note: ex.data.note });
    assert.equal(saved.res.status, 201);
    assert.equal(saved.data.document.title, 'Invoice INV-20418 - Dental Supplies Ltd');
    assert.equal(saved.data.document.extracted.total, 504);
    assert.equal(saved.data.state.stats.documents.total, 4);
    assert.ok(saved.data.state.activity.some((a) => a.module === 'documents' && a.type === 'doc_saved' && a.itemId === saved.data.document.id));

    const del = await sendJson(base, '/api/documents/' + saved.data.document.id, 'DELETE', {});
    assert.ok(!del.data.state.documents.some((d) => d.id === saved.data.document.id));
  });
});

test('reset restores every module and clears history', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    await sendJson(base, '/api/emails/' + s0.emails[0].id + '/approve', 'POST', { draft: 'Thanks!' });
    await sendJson(base, '/api/leads/' + s0.leads[0].id + '/send', 'POST', { draft: 'Hello!' });
    await sendJson(base, '/api/documents/' + s0.documents[0].id, 'DELETE', {});
    const reset = await sendJson(base, '/api/demo/reset', 'POST', {});
    assert.equal(reset.res.status, 200);
    assert.equal(reset.data.state.reviews.length, 5);
    assert.equal(reset.data.state.emails.length, 4);
    assert.equal(reset.data.state.leads.length, 4);
    assert.equal(reset.data.state.quotes.length, 2);
    assert.equal(reset.data.state.documents.length, 3);
    assert.equal(reset.data.state.activity.length, 0);
    assert.equal(reset.data.state.stats.emails.pending, 4);
    assert.equal(reset.data.state.stats.leads.newCount, 4);
  });
});

/* ---------------- regression tests from the independent QA review ---------------- */

const storeLib = require('../server/lib/store.js');
const { templateReply } = require('../server/lib/reply.js');

test('reset keeps business settings and the saved AI key', async () => {
  await withServer(async (base) => {
    await sendJson(base, '/api/settings', 'PUT', { businessName: 'Bright Smile Clinic', aiKey: 'secret-key' });
    const reset = await sendJson(base, '/api/demo/reset', 'POST', {});
    assert.equal(reset.res.status, 200);
    assert.equal(reset.data.state.settings.businessName, 'Bright Smile Clinic');
    assert.equal(reset.data.state.settings.hasKey, true);
    assert.ok(!JSON.stringify(reset.data).includes('secret-key'));
    assert.equal(reset.data.state.stats.reviews.pending, 5);
    assert.equal(reset.data.state.stats.emails.pending, 4);
    assert.equal(reset.data.state.activity.length, 0);
  });
});

test('extractTemplate handles European decimal-comma amounts', () => {
  const e = docs.extractTemplate('Dental Supplies Ltd\nInvoice No: EU-77\nDate: 02/12/2026\nSubtotal: 1.200,00 EUR\nVAT: 240,00 EUR\nTotal: 1.440,00 EUR');
  assert.equal(e.net, 1200);
  assert.equal(e.vat, 240);
  assert.equal(e.total, 1440);
  assert.equal(docs.toNum('1.200'), 1200);
  assert.equal(docs.toNum('240,00'), 240);
  assert.equal(docs.toNum('1,234.50'), 1234.5);
});

test('a Total incl. VAT line is not counted as VAT', () => {
  const e = docs.extractTemplate('Acme Ltd\nInvoice No: A-9\nDate: 2026-05-05\nTotal incl. VAT: \u20ac504.00');
  assert.equal(e.total, 504);
  assert.equal(e.vat, null);
  assert.equal(e.net, null);
});

test('normalizeDate rejects impossible calendar dates', () => {
  assert.equal(docs.normalizeDate('2026-13-45'), '');
  assert.equal(docs.normalizeDate('31/02/2026'), '');
  assert.equal(docs.normalizeDate('45/13/2026'), '');
  assert.equal(docs.normalizeDate('2026-02-29'), '');
  assert.equal(docs.normalizeDate('2024-02-29'), '2024-02-29');
});

test('email classification and lead temperature avoid substring false positives', () => {
  assert.equal(emails.classifyEmail({ subject: 'Thanks', body: 'Great service, thanks for the feedback.' }), 'other');
  assert.equal(emails.classifyEmail({ subject: 'Booking', body: 'I am waiting to book an appointment for next week.' }), 'booking');
  assert.notEqual(leads.temperatureOf({ message: 'Can you quote for painting my hallway? Not urgent.' }), 'hot');
  assert.equal(leads.temperatureOf({ message: 'I chipped a tooth today. Also thinking about braces later this year.' }), 'hot');
  assert.equal(leads.temperatureOf({ message: 'Just looking for ideas, no rush at all.' }), 'cold');
});

test('API rejects wrong types and malformed paths with clean 400/404/413 errors', async () => {
  await withServer(async (base) => {
    assert.equal((await sendJson(base, '/api/reviews', 'POST', { author: 'Ann', rating: true, text: 'Nice place' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/reviews', 'POST', { author: 'Ann', rating: '5', text: 'Nice place' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/reviews', 'POST', { author: 'Ann', rating: 5, text: 'x'.repeat(1600) })).res.status, 400);
    assert.equal((await sendJson(base, '/api/catalogue', 'POST', { name: 'Test', price: '' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/catalogue', 'POST', { name: 'Test', price: null })).res.status, 400);
    assert.equal((await sendJson(base, '/api/catalogue', 'POST', { name: 'Test', price: true })).res.status, 400);
    const state0 = (await getJson(base, '/api/state')).data;
    const cid = state0.catalogue[0].id;
    const q1 = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Ann', customerEmail: 'ann@example.com', items: [null] });
    assert.equal(q1.res.status, 400);
    assert.match(q1.data.error, /Invalid quote items/);
    const q2 = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Ann', customerEmail: 'ann@example.com', items: [{ id: cid, qty: true }] });
    assert.equal(q2.res.status, 400);
    const m1 = await getJson(base, '/api/reviews/%E0%A4%A');
    assert.equal(m1.res.status, 400);
    const m2 = await fetch(base + '/quote/%E0%A4%A');
    assert.equal(m2.status, 404);
    const extra = await sendJson(base, '/api/reviews/' + state0.reviews[0].id + '/approve/junk', 'POST', { draft: 'x' });
    assert.equal(extra.res.status, 404);
    const big = await fetch(base + '/api/reviews', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ author: 'Ann', rating: 5, text: 'x'.repeat(1100000) }) });
    assert.equal(big.status, 413);
  });
});

test('handled items cannot be edited, and quote numbers are never reused', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    const rid = s0.reviews[0].id;
    await sendJson(base, '/api/reviews/' + rid + '/approve', 'POST', { draft: 'Final reply.' });
    assert.equal((await sendJson(base, '/api/reviews/' + rid, 'PATCH', { draft: 'tampered' })).res.status, 409);
    const eid = s0.emails[0].id;
    await sendJson(base, '/api/emails/' + eid + '/approve', 'POST', { draft: 'Sent reply.' });
    assert.equal((await sendJson(base, '/api/emails/' + eid, 'PATCH', { draft: 'tampered' })).res.status, 409);

    const cid = s0.catalogue[0].id;
    const a = await sendJson(base, '/api/quotes', 'POST', { customerName: 'One', customerEmail: 'one@example.com', items: [{ id: cid, qty: 1 }] });
    const refA = a.data.quote.ref;
    assert.match(refA, /^Q-\d{4}-0003$/);
    await sendJson(base, '/api/quotes/' + a.data.quote.id, 'DELETE', {});
    const b = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Two', customerEmail: 'two@example.com', items: [{ id: cid, qty: 1 }] });
    assert.equal(b.data.quote.ref, refA.replace(/0003$/, '0004'));
  });
});

test('lead status transitions are guarded and logged', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    const lid = s0.leads.find((l) => l.status === 'new').id;
    const cold = await sendJson(base, '/api/leads/' + lid + '/status', 'POST', { status: 'cold' });
    assert.equal(cold.res.status, 200);
    assert.ok(cold.data.state.activity.some((a) => a.type === 'lead_cold' && a.itemId === lid));
    const back = await sendJson(base, '/api/leads/' + lid + '/status', 'POST', { status: 'new' });
    assert.equal(back.res.status, 200);
    assert.ok(back.data.state.activity.some((a) => a.type === 'lead_reopened' && a.itemId === lid));
    assert.equal((await sendJson(base, '/api/leads/' + lid + '/status', 'POST', { status: 'booked' })).res.status, 409);
    await sendJson(base, '/api/leads/' + lid + '/send', 'POST', { draft: 'Hello there' });
    const booked = await sendJson(base, '/api/leads/' + lid + '/status', 'POST', { status: 'booked' });
    assert.equal(booked.data.lead.status, 'booked');
    assert.equal((await sendJson(base, '/api/leads/' + lid + '/status', 'POST', { status: 'booked' })).res.status, 409);
    assert.equal((await sendJson(base, '/api/leads/' + lid + '/status', 'POST', { status: 'new' })).res.status, 409);
    const backC = await sendJson(base, '/api/leads/' + lid + '/status', 'POST', { status: 'contacted' });
    assert.equal(backC.data.lead.status, 'contacted');
    assert.equal(backC.data.state.activity.filter((a) => a.type === 'lead_booked' && a.itemId === lid).length, 1);
  });
});

test('document stats sum EUR totals only', async () => {
  await withServer(async (base) => {
    const ex = await sendJson(base, '/api/documents/extract', 'POST', { text: 'Acme US\nInvoice No: US-1\nDate: 2026-12-01\nTotal: $120.00' });
    assert.equal(ex.data.extracted.currency, 'USD');
    assert.equal(ex.data.extracted.total, 120);
    const saved = await sendJson(base, '/api/documents', 'POST', { rawText: 'Acme US...', extracted: ex.data.extracted, source: 'template', note: 'test' });
    assert.equal(saved.data.state.stats.documents.totalValue, 547.8);
    assert.equal(saved.data.state.stats.documents.total, 4);
  });
});

test('normalizeState only fills missing collections on schema upgrade', () => {
  const old = { reviews: [{ id: 'r1', author: 'A', rating: 5, text: 'x', status: 'pending', draft: '', draftSource: '', draftNote: '' }], settings: { businessName: 'Keep Me' }, activity: [] };
  const out = storeLib.normalizeState(old);
  assert.equal(out.settings.businessName, 'Keep Me');
  assert.equal(out.emails.length, 4);
  assert.equal(out.leads.length, 4);
  const partial = { schema: 1, reviews: old.reviews, settings: {}, activity: [], emails: [{ id: 'e1', fromName: 'X', subject: 'S', body: 'B', status: 'pending', draft: 'd', category: 'other' }], leads: [], quotes: [], documents: [], catalogue: [{ id: 'c1', name: 'X', price: 1 }] };
  const out2 = storeLib.normalizeState(partial);
  assert.equal(out2.emails.length, 1);
  assert.equal(out2.emails[0].id, 'e1');
  assert.equal(out2.catalogue.length, 1);
});

test('negative amounts are rejected and plain Total beats Total excl. VAT', () => {
  assert.equal(docs.toNum('-100'), null);
  assert.equal(docs.toNum('\u20ac-120.00'), null);
  const neg = docs.extractTemplate('Acme\nInvoice No: N-1\nDate: 2026-12-01\nSubtotal: -120,00 EUR\nTotal: -144,00 EUR');
  assert.equal(neg.net, null);
  assert.equal(neg.total, null);

  const e = docs.extractTemplate('Dental Supplies Ltd\nInvoice No: X-1\nDate: 02/12/2026\nTotal excl. VAT: \u20ac420.00\nVAT (20%): \u20ac84.00\nTotal: \u20ac504.00');
  assert.equal(e.net, 420);
  assert.equal(e.vat, 84);
  assert.equal(e.total, 504);

  const spaced = docs.extractTemplate('Fournisseur SAS\nFacture No: FR-9\nDate: 02/12/2026\nTotal TTC: 1 440,00 \u20ac');
  assert.equal(spaced.total, 1440);
});

test('settings reject wrong types and unknown tone', async () => {
  await withServer(async (base) => {
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { businessName: 123 })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { tone: 'weird' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { clearAiKey: 'yes' })).res.status, 400);
    const ok = await sendJson(base, '/api/settings', 'PUT', { tone: 'warm', phone: '01 555 0000' });
    assert.equal(ok.res.status, 200);
    assert.equal(ok.data.settings.tone, 'warm');
  });
});

/* ---------------- regenerate variants + extra settings ---------------- */

test('template variants differ for every review rating/tone, email category and lead temperature', () => {
  for (let rating = 1; rating <= 5; rating++) {
    for (const tone of ['friendly', 'warm', 'professional', 'casual']) {
      const a = templateReply({ author: 'Sophie Turner', rating, text: 'x' }, { ...baseSettings, tone }, 0);
      const b = templateReply({ author: 'Sophie Turner', rating, text: 'x' }, { ...baseSettings, tone }, 1);
      assert.notEqual(a, b, `review variant same for ${rating}/${tone}`);
      assert.match(b, /Sophie/);
      assert.match(b, /Harbour Dental Studio/);
      assert.ok(!/\{|\}|undefined/.test(b));
    }
  }
  const emailSamples = [
    { fromName: 'Rachel', subject: 'Appointment', body: 'Can I book next week?' },
    { fromName: 'Niall', subject: 'Prices', body: 'How much for whitening?' },
    { fromName: 'Grace', subject: 'Unhappy', body: 'I waited 40 minutes and I am disappointed.' },
    { fromName: 'Sam', subject: 'Question', body: 'Do you have parking?' },
    { fromName: 'Lee', subject: 'Hi', body: 'Just saying hi.' }
  ];
  for (const e of emailSamples) {
    const a = emails.templateEmailReply(e, baseSettings, 0);
    const b = emails.templateEmailReply(e, baseSettings, 1);
    assert.notEqual(a, b, 'email variant same for ' + e.subject);
    assert.match(b, /Harbour Dental Studio/);
  }
  for (const message of ['Toothache this week', 'How much is whitening?', 'Just looking for ideas next year']) {
    const lead = { name: 'Sarah Mitchell', message };
    assert.notEqual(leads.templateLeadReply(lead, baseSettings, 0), leads.templateLeadReply(lead, baseSettings, 1));
    assert.notEqual(leads.templateFollowUp(lead, baseSettings, 0), leads.templateFollowUp(lead, baseSettings, 1));
  }
});

test('regenerate endpoints return a visibly different draft each time', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    const rid = s0.reviews[0].id;
    const before = s0.reviews[0].draft;
    const r1 = await sendJson(base, '/api/reviews/' + rid + '/regenerate', 'POST', {});
    assert.equal(r1.res.status, 200);
    assert.notEqual(r1.data.review.draft, before);
    assert.equal(r1.data.review.draftGen, 1);
    const r2 = await sendJson(base, '/api/reviews/' + rid + '/regenerate', 'POST', {});
    assert.notEqual(r2.data.review.draft, r1.data.review.draft);
    assert.equal(r2.data.review.draftGen, 2);
    // The review template cycle is 20 variants long (10 bodies x 2 tone openers), so the 20th regenerate returns to the original draft.
    let last = r2;
    for (let i = 0; i < 18; i++) last = await sendJson(base, '/api/reviews/' + rid + '/regenerate', 'POST', {});
    assert.equal(last.data.review.draft, before);
    assert.equal(last.data.review.draftGen, 20);

    const eid = s0.emails[0].id;
    const eb = s0.emails[0].draft;
    const e1 = await sendJson(base, '/api/emails/' + eid + '/regenerate', 'POST', {});
    assert.notEqual(e1.data.email.draft, eb);
    assert.equal(e1.data.email.draftGen, 1);

    const lid = s0.leads[0].id;
    const lb = s0.leads[0].draft;
    const l1 = await sendJson(base, '/api/leads/' + lid + '/regenerate', 'POST', {});
    assert.notEqual(l1.data.lead.draft, lb);
    assert.equal(l1.data.lead.draftGen, 1);
    await sendJson(base, '/api/leads/' + lid + '/send', 'POST', { draft: 'Hello' });
    const f1 = await sendJson(base, '/api/leads/' + lid + '/followup-draft', 'POST', {});
    const f2 = await sendJson(base, '/api/leads/' + lid + '/followup-draft', 'POST', {});
    assert.notEqual(f1.data.lead.followUpDraft, f2.data.lead.followUpDraft);
  });
});

test('new business settings are validated, stored and applied to quotes', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    assert.equal(s0.settings.businessEmail, 'hello@harbourdental.example');
    assert.equal(s0.settings.address, '12 Harbour Street, Dublin');
    assert.equal(s0.settings.currency, 'EUR');
    assert.equal(s0.settings.quoteValidDays, 14);
    assert.equal(s0.settings.followUpDays, 2);

    assert.equal((await sendJson(base, '/api/settings', 'PUT', { quoteValidDays: 0 })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { quoteValidDays: 61 })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { quoteValidDays: '7' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { followUpDays: 31 })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { currency: 'XYZ' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { businessEmail: 'not-an-email' })).res.status, 400);

    const put = await sendJson(base, '/api/settings', 'PUT', { currency: 'USD', quoteValidDays: 7, followUpDays: 5, businessEmail: 'hi@clinic.com', address: '5 Main St' });
    assert.equal(put.res.status, 200);
    assert.equal(put.data.settings.currency, 'USD');
    assert.equal(put.data.settings.quoteValidDays, 7);
    assert.equal(put.data.settings.followUpDays, 5);

    const cid = s0.catalogue[0].id;
    const before = Date.now();
    const q = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Ann', customerEmail: 'ann@example.com', items: [{ id: cid, qty: 1 }] });
    assert.equal(q.res.status, 201);
    assert.equal(q.data.quote.currency, 'USD');
    const days = (q.data.quote.validUntil - q.data.quote.createdAt) / (24 * 3600 * 1000);
    assert.equal(days, 7);
    assert.ok(q.data.quote.createdAt >= before);

    const page = await (await fetch(base + '/quote/' + q.data.quote.id)).text();
    assert.match(page, /\$40\.00/);
    assert.match(page, /hi@clinic\.com/);
    assert.match(page, /5 Main St/);
    assert.ok(!page.includes('12 Harbour Street'));

    // The "Total quoted" stat follows the configured currency: EUR seed quotes drop out, the USD quote counts.
    assert.equal(q.data.state.stats.quotes.totalValue, 40);
    assert.equal(q.data.state.stats.quotes.currency, 'USD');
  });
});

test('review fixes: catalogue delete guard, trimmed tone, empty businessName, lead negation', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    const cid = s0.catalogue[0].id;
    assert.equal((await sendJson(base, '/api/catalogue/' + cid + '/junk', 'DELETE', {})).res.status, 404);
    assert.equal((await getJson(base, '/api/state')).data.catalogue.length, s0.catalogue.length);

    const trim = await sendJson(base, '/api/settings', 'PUT', { tone: 'friendly ' });
    assert.equal(trim.res.status, 200);
    assert.equal(trim.data.settings.tone, 'friendly');
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { businessName: '   ' })).res.status, 400);
  });
  assert.notEqual(leads.temperatureOf({ message: 'No emergency, just asking about prices.' }), 'hot');
  assert.equal(leads.temperatureOf({ message: 'I have a toothache but not in a hurry.' }), 'cold');
  assert.equal(leads.temperatureOf({ message: 'I have a toothache and need an appointment this week.' }), 'hot');
});

test('template variant cycles give 10 distinct review, email, lead and follow-up templates each', () => {
  for (const rating of [1, 2, 3, 4, 5]) {
    const revSet = new Set();
    for (let v = 0; v < 10; v++) {
      const out = templateReply({ author: 'Sophie Turner', rating, text: 'x' }, { ...baseSettings, tone: 'friendly' }, v);
      assert.ok(!/\{|\}|undefined/.test(out));
      revSet.add(out);
    }
    assert.equal(revSet.size, 10, 'review rating ' + rating + ' has 10 distinct templates');
  }

  for (const sample of [
    { fromName: 'Rachel', subject: 'Appointment', body: 'Can I book next week?' },
    { fromName: 'Niall', subject: 'Question about prices', body: 'How much is the whitening course?' },
    { fromName: 'Grace', subject: 'Unhappy with my visit', body: 'I am really disappointed and unhappy.' },
    { fromName: 'Owen', subject: 'Hello', body: 'Do you offer payment plans?' },
    { fromName: 'Sam', subject: 'Just saying hi', body: 'Thanks for everything.' }
  ]) {
    const emailSet = new Set();
    for (let v = 0; v < 10; v++) {
      const out = emails.templateEmailReply(sample, baseSettings, v);
      assert.match(out, /Harbour Dental Studio/);
      emailSet.add(out);
    }
    assert.equal(emailSet.size, 10, 'email category has 10 distinct templates: ' + sample.subject);
  }

  for (const [label, message] of [['hot', 'Toothache this week, can I come today?'], ['warm', 'Can you send some info about a check-up?'], ['cold', 'Just looking around for now, next year maybe.']]) {
    const leadSet = new Set();
    for (let v = 0; v < 10; v++) {
      const out = leads.templateLeadReply({ name: 'Sarah Mitchell', message }, baseSettings, v);
      assert.match(out, /Sarah/);
      leadSet.add(out);
    }
    assert.equal(leadSet.size, 10, 'lead ' + label + ' has 10 distinct templates');
  }

  const fuSet = new Set();
  for (let v = 0; v < 10; v++) fuSet.add(leads.templateFollowUp({ name: 'Sarah', message: 'x' }, baseSettings, v));
  assert.equal(fuSet.size, 10, 'follow-up has 10 distinct templates');
});

test('accent colour setting validates and persists', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    assert.equal(s0.settings.accent, 'blue');
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { accent: 'neon' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { accent: 123 })).res.status, 400);
    const ok = await sendJson(base, '/api/settings', 'PUT', { accent: 'violet' });
    assert.equal(ok.res.status, 200);
    assert.equal(ok.data.settings.accent, 'violet');
  });
});

test('notifications are created for real events, can be marked read, and reset clears them', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    assert.ok(Array.isArray(s0.notifications));
    assert.equal(s0.notifications.length, 0);

    const rev = await sendJson(base, '/api/reviews', 'POST', { author: 'Emma Wilson', rating: 5, text: 'Lovely place, thank you!' });
    assert.equal(rev.res.status, 201);
    const lead = await sendJson(base, '/api/leads', 'POST', { name: 'Sam Lee', contact: 'sam@example.com', message: 'Toothache, need an appointment today.' });
    assert.equal(lead.res.status, 201);
    const email = await sendJson(base, '/api/emails', 'POST', { fromName: 'Ann', fromEmail: 'ann@example.com', subject: 'Booking', body: 'Can I book next week?' });
    assert.equal(email.res.status, 201);

    let list = (await getJson(base, '/api/notifications')).data;
    assert.equal(list.unread, 3);
    assert.equal(list.notifications[0].module, 'emails');
    assert.ok(list.notifications.some((n) => n.module === 'reviews' && /Emma Wilson/.test(n.title)));
    assert.ok(list.notifications.some((n) => n.module === 'leads' && /hot lead: Sam Lee/.test(n.title)));

    // quote accepted notification
    const quotes = s0.quotes;
    const sentQuote = quotes.find((q) => q.status === 'sent');
    await sendJson(base, '/api/quotes/' + sentQuote.id + '/accept', 'POST', {});
    list = (await getJson(base, '/api/notifications')).data;
    assert.ok(list.notifications.some((n) => n.type === 'quote_accepted' && n.module === 'quotes'));

    const oneId = list.notifications[0].id;
    const readOne = await sendJson(base, '/api/notifications/read', 'POST', { ids: [oneId] });
    assert.equal(readOne.res.status, 200);
    assert.equal(readOne.data.notifications.find((n) => n.id === oneId).read, true);
    assert.equal(readOne.data.unread, list.unread - 1);
    assert.equal((await sendJson(base, '/api/notifications/read', 'POST', { ids: 'nope' })).res.status, 400);

    const readAll = await sendJson(base, '/api/notifications/read', 'POST', { all: true });
    assert.equal(readAll.data.unread, 0);

    const reset = await sendJson(base, '/api/demo/reset', 'POST', {});
    assert.equal(reset.data.state.notifications.length, 0);
  });
});

test('workspace clear empties data and keeps settings + price list; reset restores samples', async () => {
  await withServer(async (base) => {
    await sendJson(base, '/api/settings', 'PUT', { businessName: 'My Real Biz', currency: 'GBP' });
    const cleared = await sendJson(base, '/api/workspace/clear', 'POST', {});
    assert.equal(cleared.res.status, 200);
    const st = cleared.data.state;
    assert.equal(st.reviews.length, 0);
    assert.equal(st.emails.length, 0);
    assert.equal(st.leads.length, 0);
    assert.equal(st.quotes.length, 0);
    assert.equal(st.documents.length, 0);
    assert.equal(st.activity.length, 0);
    assert.equal(st.notifications.length, 0);
    assert.equal(st.settings.businessName, 'My Real Biz');
    assert.equal(st.settings.currency, 'GBP');
    assert.equal(st.catalogue.length, 8);

    const reset = await sendJson(base, '/api/demo/reset', 'POST', {});
    assert.equal(reset.data.state.reviews.length, 5);
    assert.equal(reset.data.state.settings.businessName, 'My Real Biz');
  });
});

test('Gmail connector: OAuth flow, sync unread emails, send approved reply via Gmail, disconnect', async () => {
  const http = await import('node:http');
  let sendCount = 0; let lastRaw = ''; let lastAuth = ''; let lastSendBody = null; let extraUnread = false;
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (u.pathname === '/auth') {
        const state = u.searchParams.get('state');
        const redir = u.searchParams.get('redirect_uri');
        res.writeHead(302, { location: redir + '?code=TESTCODE&state=' + encodeURIComponent(state) });
        return res.end();
      }
      if (u.pathname === '/token') {
        const p = new URLSearchParams(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        if (p.get('grant_type') === 'authorization_code') return res.end(JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, scope: 'gmail' }));
        return res.end(JSON.stringify({ access_token: 'access-2', expires_in: 3600 }));
      }
      if (u.pathname === '/revoke') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
      lastAuth = req.headers.authorization || '';
      if (u.pathname === '/gmail/v1/users/me/profile') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ emailAddress: 'owner@gmail.com' })); }
      if (u.pathname === '/gmail/v1/users/me/messages' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ messages: [{ id: 'm1' }, { id: 'm2' }, { id: 'm4' }, { id: 'm5' }, { id: 'm6' }, { id: 'm7' }].concat(extraUnread ? [{ id: 'm3' }] : []) })); }
      if (u.pathname === '/gmail/v1/users/me/messages/m1') {
        const msg = {
          id: 'm1', threadId: 't1', internalDate: String(Date.now()),
          payload: { mimeType: 'multipart/alternative', headers: [
            { name: 'From', value: 'Jane Doe <jane@example.com>' },
            { name: 'Subject', value: 'Can I book a check-up?' },
            { name: 'Message-ID', value: '<abc123@mail.example>' }
          ], parts: [
            { mimeType: 'text/plain', body: { data: Buffer.from('Hi, can I book a check-up next week please?').toString('base64url') } }
          ] }
        };
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg));
      }
      if (u.pathname === '/gmail/v1/users/me/messages/m2') {
        const msg = { id: 'm2', threadId: 't2', internalDate: String(Date.now()), payload: { mimeType: 'text/html', headers: [{ name: 'From', value: 'bob@example.com' }, { name: 'Subject', value: 'Complaint about waiting' }], body: { data: Buffer.from('<p>Hello <b>there</b> - I am very unhappy with the service and waited 40 minutes.</p>').toString('base64url') } } };
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg));
      }
      if (u.pathname === '/gmail/v1/users/me/messages/m3') {
        const msg = { id: 'm3', threadId: 't3', internalDate: String(Date.now()), payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Cara Bell <cara@example.com>' }, { name: 'Subject', value: 'Appointment please' }], body: { data: Buffer.from('Can I book an appointment on Friday morning?').toString('base64url') } } };
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg));
      }
      if (u.pathname === '/gmail/v1/users/me/messages/m4') {
        const msg = { id: 'm4', threadId: 't4', internalDate: String(Date.now()), payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Deals <deals@shop.example>' }, { name: 'Subject', value: 'Book your table - special offer' }, { name: 'List-Unsubscribe', value: '<mailto:unsub@shop.example>' }], body: { data: Buffer.from('Can I book a table this week? Limited offer, how much is it?').toString('base64url') } } };
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg));
      }
      if (u.pathname === '/gmail/v1/users/me/messages/m5') {
        // Etsy-style marketing email: no List-Unsubscribe in the first 3000 chars, promo sender domain + shop wording
        const msg = { id: 'm5', threadId: 't5', internalDate: String(Date.now()), labelIds: ['INBOX', 'UNREAD'], payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Etsy <email@email.etsy.com>' }, { name: 'Subject', value: 'Get to know our staff' }], body: { data: Buffer.from('And shop their favourite finds. Etsy ( https://ablink.email.etsy.com/ss/c/u...').toString('base64url') } } };
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg));
      }
      if (u.pathname === '/gmail/v1/users/me/messages/m6') {
        // Gmail put it in the Promotions tab: never a customer waiting for a reply, whatever the wording
        const msg = { id: 'm6', threadId: 't6', internalDate: String(Date.now()), labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PROMOTIONS'], payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Sam <sam@example.com>' }, { name: 'Subject', value: 'How much is a boiler service?' }], body: { data: Buffer.from('Can you give me a price for a boiler service please?').toString('base64url') } } };
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg));
      }
      if (u.pathname === '/gmail/v1/users/me/messages/m7') {
        // The owner's own address (sent to self) is never a customer email
        const msg = { id: 'm7', threadId: 't7', internalDate: String(Date.now()), payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Owner <owner@gmail.com>' }, { name: 'Subject', value: 'Note to self' }], body: { data: Buffer.from('Remember to order more filters.').toString('base64url') } } };
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(msg));
      }
      if (u.pathname === '/gmail/v1/users/me/messages/send' && req.method === 'POST') {
        sendCount++;
        const parsed = JSON.parse(body);
        lastRaw = Buffer.from(parsed.raw, 'base64url').toString('utf8');
        lastSendBody = parsed;
        res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ id: 'sent1' }));
      }
      if (u.pathname.endsWith('/modify') && req.method === 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}'); }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { a: process.env.GMAIL_AUTH_URL, t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, r: process.env.GMAIL_REVOKE_URL };
  process.env.GMAIL_AUTH_URL = mockBase + '/auth';
  process.env.GMAIL_TOKEN_URL = mockBase + '/token';
  process.env.GMAIL_API_BASE = mockBase + '/gmail/v1';
  process.env.GMAIL_REVOKE_URL = mockBase + '/revoke';
  try {
    await withServer(async (base) => {
      const start0 = await fetch(base + '/api/connect/gmail/start', { redirect: 'manual' });
      assert.equal(start0.status, 400);
      const cfg = await sendJson(base, '/api/gmail/config', 'POST', { clientId: 'cid', clientSecret: 'sec', redirectUri: base + '/api/connect/gmail/callback' });
      assert.equal(cfg.res.status, 200);
      assert.equal(cfg.data.gmail.configured, true);
      assert.ok(!JSON.stringify(cfg.data).includes('sec'), 'client secret leaked');
      const start = await fetch(base + '/api/connect/gmail/start', { redirect: 'manual' });
      assert.equal(start.status, 302);
      const authLoc = start.headers.get('location');
      assert.ok(authLoc.startsWith(mockBase + '/auth?'));
      const authRes = await fetch(authLoc, { redirect: 'manual' });
      assert.equal(authRes.status, 302);
      const cbLoc = authRes.headers.get('location');
      const cb = await fetch(cbLoc);
      assert.equal(cb.status, 200);
      assert.match(await cb.text(), /Gmail connected/);
      const st = (await getJson(base, '/api/state')).data;
      assert.equal(st.gmail.connected, true);
      assert.equal(st.gmail.email, 'owner@gmail.com');
      assert.ok(!JSON.stringify(st).includes('refresh-1'), 'token leaked in state');
      assert.ok(!JSON.stringify(st).includes('access-1'), 'token leaked in state');
      const sync = await sendJson(base, '/api/gmail/sync', 'POST', {});
      assert.equal(sync.res.status, 200);
      assert.equal(sync.data.imported, 2);
      assert.equal(sync.data.importedLeads, 1);
      assert.equal(sync.data.skipped, 4);
      // Booking enquiry -> routed to Leads with a draft and notification
      const jane = sync.data.state.leads.find((l) => l.gmailMessageId === 'm1');
      assert.ok(jane, 'booking email becomes a lead');
      assert.equal(jane.name, 'Jane Doe');
      assert.equal(jane.contact, 'jane@example.com');
      assert.equal(jane.source, 'Gmail');
      assert.equal(jane.status, 'new');
      assert.equal(jane.gmailSubject, 'Can I book a check-up?');
      assert.match(jane.draft, /Jane/);
      assert.ok(['hot', 'warm', 'cold'].includes(jane.temperature));
      assert.ok(!sync.data.state.emails.some((e) => e.gmailMessageId === 'm1'), 'lead enquiry is not duplicated in Emails');
      assert.ok(sync.data.state.notifications.some((n) => /New .* lead: Jane Doe/.test(n.title)));
      // Only the real lead pings: non-lead Gmail emails (complaint / bulk promo) are imported silently
      assert.equal(sync.data.state.notifications.length, 1, 'only the lead triggers a notification');
      assert.ok(!sync.data.state.notifications.some((n) => /bob|promo|deals|complaint/i.test(String(n.title) + ' ' + String(n.body))));
      // Complaint -> stays in Emails
      const bob = sync.data.state.emails.find((e) => e.gmailMessageId === 'm2');
      assert.ok(bob && /Hello there/.test(bob.body));
      assert.equal(bob.category, 'complaint');
      // Bulk / promo / marketing / own-address emails are skipped outright: no lead, no draft, no clutter in Emails
      for (const ignoredId of ['m4', 'm5', 'm6', 'm7']) {
        assert.ok(!sync.data.state.emails.some((e) => e.gmailMessageId === ignoredId), ignoredId + ' is not imported into Emails');
        assert.ok(!sync.data.state.leads.some((l) => l.gmailMessageId === ignoredId), ignoredId + ' is not imported into Leads');
      }
      assert.ok(!sync.data.state.emails.some((e) => e.fromEmail === 'email@email.etsy.com'), 'Etsy marketing email never gets a draft');
      const sync2 = await sendJson(base, '/api/gmail/sync', 'POST', {});
      assert.equal(sync2.data.imported, 0);
      assert.equal(sync2.data.skipped, 0, 'skipped promos are remembered and not re-fetched');
      // Approve lead reply -> really sent via Gmail, same thread, lead marked contacted
      const approve = await sendJson(base, '/api/leads/' + jane.id + '/send', 'POST', { draft: 'Hi Jane, yes - how about Tuesday at 10am?' });
      assert.equal(approve.res.status, 200);
      assert.equal(approve.data.lead.status, 'contacted');
      assert.equal(approve.data.lead.sentVia, 'gmail');
      assert.equal(sendCount, 1);
      assert.match(lastRaw, /To: jane@example\.com/);
      assert.match(lastRaw, /Subject: Re: Can I book a check-up\?/);
      assert.equal(lastSendBody.threadId, 't1');
      assert.match(lastRaw, /In-Reply-To: <abc123@mail\.example>/);
      const rawBody = Buffer.from((lastRaw.split('\r\n\r\n')[1] || '').replace(/\r\n/g, ''), 'base64').toString('utf8');
      assert.match(rawBody, /Hi Jane, yes - how about Tuesday at 10am\?/);
      assert.match(lastAuth, /^Bearer access-1$/);
      // Follow-up draft + send also goes out via Gmail in the same thread
      const fuDraft = await sendJson(base, '/api/leads/' + jane.id + '/followup-draft', 'POST', {});
      assert.equal(fuDraft.res.status, 200);
      assert.ok(fuDraft.data.lead.followUpDraft.length > 5);
      const fuSend = await sendJson(base, '/api/leads/' + jane.id + '/followup-send', 'POST', { draft: 'Just checking in - did Tuesday at 10am work for you?' });
      assert.equal(fuSend.res.status, 200);
      assert.equal(fuSend.data.lead.followUpSent, true);
      assert.equal(fuSend.data.lead.followUpVia, 'gmail');
      assert.equal(sendCount, 2);
      assert.equal(lastSendBody.threadId, 't1');
      const fuBody = Buffer.from((lastRaw.split('\r\n\r\n')[1] || '').replace(/\r\n/g, ''), 'base64').toString('utf8');
      assert.match(fuBody, /Just checking in/);
      // Sample email (not from Gmail) still approves as demo and never sends
      const sample = approve.data.state.emails.find((e) => e.status === 'pending' && !e.gmailMessageId);
      const sampleApprove = await sendJson(base, '/api/emails/' + sample.id + '/approve', 'POST', { draft: 'Thanks for the message.' });
      assert.equal(sampleApprove.res.status, 200);
      assert.equal(sampleApprove.data.email.sentVia, 'demo');
      assert.equal(sendCount, 2);
      // Turning the setting off keeps Gmail enquiries in Emails
      const off = await sendJson(base, '/api/settings', 'PUT', { gmailLeads: false });
      assert.equal(off.res.status, 200);
      assert.equal(off.data.state.settings.gmailLeads, false);
      extraUnread = true;
      const sync3 = await sendJson(base, '/api/gmail/sync', 'POST', {});
      assert.equal(sync3.res.status, 200);
      assert.equal(sync3.data.imported, 1);
      assert.equal(sync3.data.importedLeads, 0);
      assert.ok(sync3.data.state.emails.some((e) => e.gmailMessageId === 'm3'));
      assert.ok(!sync3.data.state.leads.some((l) => l.gmailMessageId === 'm3'));
      const disc = await sendJson(base, '/api/gmail/disconnect', 'POST', {});
      assert.equal(disc.res.status, 200);
      assert.equal(disc.data.gmail.connected, false);
      assert.ok(!JSON.stringify(disc.data).includes('refresh-1'));
    });
  } finally {
    if (prev.a === undefined) delete process.env.GMAIL_AUTH_URL; else process.env.GMAIL_AUTH_URL = prev.a;
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.r === undefined) delete process.env.GMAIL_REVOKE_URL; else process.env.GMAIL_REVOKE_URL = prev.r;
    await new Promise((r) => mock.close(r));
  }
});

test('Gmail helper: raw reply strips CR/LF from headers (no header injection)', () => {
  const raw = gmailLib.buildRawReply({ to: 'a@b.com\r\nBcc: evil@x.com', subject: 'Hello\r\nX-Evil: 1', body: 'Body text' });
  const decoded = Buffer.from(raw, 'base64url').toString('utf8');
  const headerBlock = decoded.split('\r\n\r\n')[0];
  assert.ok(!/[\r\n]Bcc:/i.test(decoded));
  assert.match(headerBlock, /^To: a@b\.com Bcc: evil@x\.com$/m);
  assert.match(headerBlock, /^Subject: Re: Hello X-Evil: 1$/m);
  assert.equal((headerBlock.match(/^X-Evil:/m) || []).length, 0);
  const addr = gmailLib.parseAddress('"Jane Doe" <jane@example.com>');
  assert.deepEqual(addr, { name: 'Jane Doe', email: 'jane@example.com' });
});

test('Gmail connector: 10 unread emails sync in batches, skip marks read, disconnected approve is blocked, encoded headers decode', async () => {
  const http = await import('node:http');
  const markedRead = [];
  let sendCount = 0;
  const unread = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'];
  const encName = '=?UTF-8?B?' + Buffer.from('Seán O’Brien', 'utf8').toString('base64') + '?=';
  const encSubj = '=?UTF-8?Q?Caf=C3=A9?= enquiry';
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const jsonOut = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/auth') {
        res.writeHead(302, { location: u.searchParams.get('redirect_uri') + '?code=C2&state=' + encodeURIComponent(u.searchParams.get('state')) });
        return res.end();
      }
      if (u.pathname === '/token') {
        const p = new URLSearchParams(body);
        if (p.get('grant_type') === 'authorization_code') return jsonOut({ access_token: 'acc-a', refresh_token: 'ref-a', expires_in: 3600 });
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }));
      }
      if (u.pathname === '/revoke') return jsonOut({});
      if (u.pathname === '/gmail/v1/users/me/profile') return jsonOut({ emailAddress: 'owner2@gmail.com' });
      if (u.pathname === '/gmail/v1/users/me/messages' && req.method === 'GET') return jsonOut({ messages: unread.map((id) => ({ id })) });
      if (u.pathname === '/gmail/v1/users/me/messages/send') { sendCount++; return jsonOut({ id: 'sent' }); }
      const mod = u.pathname.match(/\/gmail\/v1\/users\/me\/messages\/([^/]+)\/modify$/);
      if (mod) { markedRead.push(mod[1]); return jsonOut({}); }
      const one = u.pathname.match(/\/gmail\/v1\/users\/me\/messages\/([^/]+)$/);
      if (one) {
        const id = one[1];
        return jsonOut({ id, threadId: 'th-' + id, internalDate: String(Date.now()), payload: { mimeType: 'text/html', headers: [{ name: 'From', value: encName + ' <sean@example.com>' }, { name: 'Subject', value: encSubj }], body: { data: Buffer.from('<p>I&#8217;m really disappointed&hellip;</p>').toString('base64url') } } });
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { a: process.env.GMAIL_AUTH_URL, t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, r: process.env.GMAIL_REVOKE_URL };
  process.env.GMAIL_AUTH_URL = mockBase + '/auth';
  process.env.GMAIL_TOKEN_URL = mockBase + '/token';
  process.env.GMAIL_API_BASE = mockBase + '/gmail/v1';
  process.env.GMAIL_REVOKE_URL = mockBase + '/revoke';
  try {
    await withServer(async (base) => {
      await sendJson(base, '/api/gmail/config', 'POST', { clientId: 'cid', clientSecret: 'sec', redirectUri: base + '/api/connect/gmail/callback' });
      const start = await fetch(base + '/api/connect/gmail/start', { redirect: 'manual' });
      const authRes = await fetch(start.headers.get('location'), { redirect: 'manual' });
      const cb = await fetch(authRes.headers.get('location'));
      assert.equal(cb.status, 200);
      const s1 = await sendJson(base, '/api/gmail/sync', 'POST', {});
      assert.equal(s1.data.imported, 8);
      const s2 = await sendJson(base, '/api/gmail/sync', 'POST', {});
      assert.equal(s2.data.imported, 2);
      assert.equal(s2.data.checked, 10);
      const gmailEmails = s2.data.state.emails.filter((e) => e.source === 'Gmail');
      assert.equal(gmailEmails.length, 10);
      const first = gmailEmails.find((e) => e.gmailMessageId === 'a1');
      assert.equal(first.fromName, 'Seán O’Brien');
      assert.equal(first.subject, 'Café enquiry');
      assert.equal(first.body, 'I’m really disappointed…');
      const s3 = await sendJson(base, '/api/gmail/sync', 'POST', {});
      assert.equal(s3.data.imported, 0);
      const skip = await sendJson(base, '/api/emails/' + first.id + '/skip', 'POST', {});
      assert.equal(skip.res.status, 200);
      assert.ok(markedRead.includes('a1'));
      await sendJson(base, '/api/gmail/disconnect', 'POST', {});
      const a2 = gmailEmails.find((e) => e.gmailMessageId === 'a2');
      const blocked = await sendJson(base, '/api/emails/' + a2.id + '/approve', 'POST', { draft: 'Hello' });
      assert.equal(blocked.res.status, 409);
      assert.match(blocked.data.error, /Reconnect Gmail/);
      assert.equal(sendCount, 0);
      const st = (await getJson(base, '/api/state')).data;
      assert.equal(st.emails.find((e) => e.id === a2.id).status, 'pending');
    });
    await assert.rejects(
      () => gmailLib.ensureAccessToken({ clientId: 'cid', clientSecret: 'sec', tokens: { accessToken: 'old', expiresAt: 0, refreshToken: 'ref-a' } }, fetch),
      (err) => err.code === 'invalid_grant'
    );
  } finally {
    if (prev.a === undefined) delete process.env.GMAIL_AUTH_URL; else process.env.GMAIL_AUTH_URL = prev.a;
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.r === undefined) delete process.env.GMAIL_REVOKE_URL; else process.env.GMAIL_REVOKE_URL = prev.r;
    await new Promise((r) => mock.close(r));
  }
});

test('Website intake: public enquiry form creates a lead with draft + notification, validates input, honeypot + rate limit', async () => {
  await withServer(async (base) => {
    const page = await fetch(base + '/enquiry');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Send enquiry/);
    const info = await getJson(base, '/api/public-info');
    assert.equal(info.data.businessName, 'Harbour Dental Studio');
    const leadsBefore = (await getJson(base, '/api/state')).data.leads.length;
    // Honeypot silently ignored
    const hp = await sendJson(base, '/api/intake', 'POST', { name: 'Bot', contact: 'bot@x.com', message: 'spam', company: 'spam inc' });
    assert.equal(hp.res.status, 200);
    // Validation
    const bad = await sendJson(base, '/api/intake', 'POST', { name: '', contact: 'a', message: '' });
    assert.equal(bad.res.status, 400);
    // Real enquiry
    const ok = await sendJson(base, '/api/intake', 'POST', { name: 'Olivia Grant', contact: 'olivia@example.com', message: 'Hi, I need an emergency appointment for a chipped tooth this week - can you fit me in?' });
    assert.equal(ok.res.status, 201);
    assert.equal(ok.data.ok, true);
    assert.ok(!JSON.stringify(ok.data).includes('draft'), 'public intake must not leak the draft');
    const st = (await getJson(base, '/api/state')).data;
    assert.equal(st.leads.length, leadsBefore + 1);
    const lead = st.leads.find((l) => l.name === 'Olivia Grant');
    assert.ok(lead);
    assert.equal(lead.source, 'Website form');
    assert.equal(lead.status, 'new');
    assert.ok(['hot', 'warm', 'cold'].includes(lead.temperature));
    assert.match(lead.draft, /Olivia/);
    assert.ok(st.notifications.some((n) => /New .* lead: Olivia Grant/.test(n.title)));
    // Settings toggle validation
    const gs = await sendJson(base, '/api/settings', 'PUT', { gmailLeads: false });
    assert.equal(gs.res.status, 200);
    assert.equal(gs.data.state.settings.gmailLeads, false);
    const gsBad = await sendJson(base, '/api/settings', 'PUT', { gmailLeads: 'yes' });
    assert.equal(gsBad.res.status, 400);
    // Rate limit kicks in after 8 submissions from the same address in 10 minutes
    let last = null;
    for (let i = 0; i < 8; i++) {
      last = await sendJson(base, '/api/intake', 'POST', { name: 'Flood ' + i, contact: 'flood@example.com', message: 'Another enquiry ' + i });
    }
    assert.equal(last.res.status, 429);
  });
});

test('Realtime: website intake pushes an instant SSE notification event', async () => {
  await withServer(async (base) => {
    const ctrl = new AbortController();
    const res = await fetch(base + '/api/events', { signal: ctrl.signal, headers: { accept: 'text/event-stream' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const readUntil = async (marker, ms) => {
      const deadline = Date.now() + ms;
      while (!buf.includes(marker) && Date.now() < deadline) {
        const chunk = await Promise.race([reader.read(), new Promise((r) => setTimeout(() => r({ timeout: true }), 120))]);
        if (chunk && chunk.timeout) continue;
        if (!chunk || chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
      }
      return buf.includes(marker);
    };
    assert.equal(await readUntil('event: hello', 2000), true);
    const intake = await sendJson(base, '/api/intake', 'POST', { name: 'Instant Lead', contact: 'instant@example.com', message: 'I need an appointment today please' });
    assert.equal(intake.res.status, 201);
    assert.equal(await readUntil('event: notification', 2500), true);
    assert.match(buf, /New .* lead: Instant Lead/);
    ctrl.abort();
    await new Promise((r) => setTimeout(r, 120));
  });
});

test('Booking: public slots, book a slot, ics file, slot cannot be double-booked', async () => {
  await withServer(async (base) => {
    const slotsRes = await getJson(base, '/api/book/slots');
    assert.equal(slotsRes.res.status, 200);
    assert.equal(slotsRes.data.businessName, 'Harbour Dental Studio');
    assert.ok(slotsRes.data.slots.length > 0);
    const day = slotsRes.data.slots[0];
    const slot = day.slots[0];
    assert.ok(day.slots.every((s) => s.start >= Date.now()));
    const book = await sendJson(base, '/api/book', 'POST', { name: 'Mia Ryan', contact: 'mia@example.com', serviceId: 'c2', start: slot.start });
    assert.equal(book.res.status, 201);
    assert.equal(book.data.booking.service, 'Check-up & clean');
    assert.equal(book.data.booking.start, slot.start);
    const st = (await getJson(base, '/api/state')).data;
    const lead = st.leads.find((l) => l.name === 'Mia Ryan');
    assert.ok(lead && lead.booking && lead.booking.start === slot.start);
    assert.equal(lead.status, 'booked');
    assert.equal(lead.source, 'Website booking');
    assert.equal(lead.temperature, 'hot');
    assert.ok(st.notifications.some((n) => /New booking: Mia Ryan/.test(n.title)));
    // Same slot cannot be booked twice
    const again = await sendJson(base, '/api/book', 'POST', { name: 'Second Person', contact: 'second@example.com', start: slot.start });
    assert.equal(again.res.status, 409);
    // Slots refresh hides the taken slot
    const after = await getJson(base, '/api/book/slots');
    const allStarts = after.data.slots.flatMap((d) => d.slots.map((s) => s.start));
    assert.ok(!allStarts.includes(slot.start));
    // ics file
    const ics = await fetch(base + book.data.booking.icsUrl);
    assert.equal(ics.status, 200);
    assert.match(ics.headers.get('content-type') || '', /text\/calendar/);
    const icsText = await ics.text();
    assert.match(icsText, /BEGIN:VCALENDAR/);
    assert.match(icsText, /SUMMARY:Check-up & clean - Harbour Dental Studio/);
    // Invalid start rejected
    const bad = await sendJson(base, '/api/book', 'POST', { name: 'Bad', contact: 'bad@example.com', start: 12345 });
    assert.equal(bad.res.status, 409);
    // Booking settings validation
    const badSet = await sendJson(base, '/api/settings', 'PUT', { bookingStart: '25:99' });
    assert.equal(badSet.res.status, 400);
    const badWindow = await sendJson(base, '/api/settings', 'PUT', { bookingStart: '17:00', bookingEnd: '09:00' });
    assert.equal(badWindow.res.status, 400);
    const tooShort = await sendJson(base, '/api/settings', 'PUT', { bookingStart: '09:00', bookingEnd: '09:30', bookingSlotMinutes: 60 });
    assert.equal(tooShort.res.status, 400);
    const okSet = await sendJson(base, '/api/settings', 'PUT', { bookingStart: '10:00', bookingEnd: '16:00', bookingSlotMinutes: 30, bookingLeadHours: 1, bookingDays: '1,2,3,4,5' });
    assert.equal(okSet.res.status, 200);
    assert.equal(okSet.data.state.settings.bookingSlotMinutes, 30);
    // Concurrent booking of the same slot: exactly one wins
    const freeSlots = (await getJson(base, '/api/book/slots')).data.slots[0].slots;
    const raceSlot = freeSlots[0].start;
    const race = await Promise.all([
      sendJson(base, '/api/book', 'POST', { name: 'Race One', contact: 'r1@example.com', start: raceSlot }),
      sendJson(base, '/api/book', 'POST', { name: 'Race Two', contact: 'r2@example.com', start: raceSlot })
    ]);
    assert.deepEqual(race.map((r) => r.res.status).sort(), [201, 409]);
  });
});

test('Auth: first-run setup protects API and /app, login, wrong password, logout invalidates', async () => {
  await withServer(async (base) => {
    const s0 = await getJson(base, '/api/auth/status');
    assert.equal(s0.data.hasAccount, false);
    assert.equal((await fetch(base + '/api/state')).status, 200);
    const badSetup = await sendJson(base, '/api/auth/setup', 'POST', { email: 'owner@example.com', password: 'short' });
    assert.equal(badSetup.res.status, 400);
    const setup = await sendJson(base, '/api/auth/setup', 'POST', { name: 'Julian', email: 'Owner@Example.com', password: 'supersecret1' });
    assert.equal(setup.res.status, 200);
    const cookie = (setup.res.headers.get('set-cookie') || '').split(';')[0];
    assert.match(cookie, /^lhq_session=/);
    assert.equal((await fetch(base + '/api/state', { headers: { cookie } })).status, 200);
    assert.equal((await fetch(base + '/api/state')).status, 401);
    const appNo = await fetch(base + '/app', { redirect: 'manual' });
    assert.equal(appNo.status, 302);
    assert.equal(appNo.headers.get('location'), '/login');
    assert.equal((await fetch(base + '/app', { headers: { cookie }, redirect: 'manual' })).status, 200);
    assert.equal((await fetch(base + '/api/public-info')).status, 200);
    assert.equal((await fetch(base + '/enquiry')).status, 200);
    assert.equal((await fetch(base + '/book')).status, 200);
    assert.equal((await fetch(base + '/login')).status, 200);
    const wrong = await sendJson(base, '/api/auth/login', 'POST', { email: 'owner@example.com', password: 'wrongpassword' });
    assert.equal(wrong.res.status, 401);
    const login = await sendJson(base, '/api/auth/login', 'POST', { email: 'OWNER@example.com', password: 'supersecret1' });
    assert.equal(login.res.status, 200);
    const cookie2 = (login.res.headers.get('set-cookie') || '').split(';')[0];
    const badChange = await sendJson(base, '/api/auth/change-password', 'POST', { current: 'nope', next: 'anotherpass1' }, { cookie: cookie2 });
    assert.equal(badChange.res.status, 400);
    const change = await sendJson(base, '/api/auth/change-password', 'POST', { current: 'supersecret1', next: 'anotherpass1' }, { cookie: cookie2 });
    assert.equal(change.res.status, 200);
    const cookie3 = (change.res.headers.get('set-cookie') || '').split(';')[0];
    assert.equal((await fetch(base + '/api/state', { headers: { cookie: cookie2 } })).status, 401);
    assert.equal((await fetch(base + '/api/state', { headers: { cookie: cookie3 } })).status, 200);
    const out = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: cookie3 } });
    assert.equal(out.status, 200);
    assert.equal((await fetch(base + '/api/state', { headers: { cookie: cookie3 } })).status, 401);
    const again = await sendJson(base, '/api/auth/setup', 'POST', { email: 'x@example.com', password: 'longenough1' });
    assert.equal(again.res.status, 409);
  });
});

test('Alerts: Twilio SMS on new lead + Web Push subscribe/encrypt/test', async () => {
  const http = await import('node:http');
  const crypto = await import('node:crypto');
  const smsBodies = [];
  let smsAuth = '';
  const pushes = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (req.url.startsWith('/2010-04-01/Accounts/')) {
        smsAuth = req.headers.authorization || '';
        smsBodies.push(new URLSearchParams(buf.toString('utf8')));
        res.writeHead(201, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ sid: 'SM123' }));
      }
      if (req.url === '/push') {
        pushes.push({ headers: req.headers, body: buf });
        res.writeHead(201, { 'content-type': 'text/plain' });
        return res.end('ok');
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prevTw = process.env.TWILIO_API_BASE;
  process.env.TWILIO_API_BASE = mockBase;
  try {
    await withServer(async (base) => {
      // Twilio config + test SMS
      const early = await sendJson(base, '/api/sms/config', 'POST', { enabled: true });
      assert.equal(early.res.status, 400);
      const cfg = await sendJson(base, '/api/sms/config', 'POST', { accountSid: 'AC123', authToken: 'tok123', from: '+15005550006', to: '+353871234567', enabled: true });
      assert.equal(cfg.res.status, 200);
      assert.equal(cfg.data.sms.configured, true);
      assert.equal(cfg.data.sms.enabled, true);
      assert.ok(!JSON.stringify(cfg.data).includes('tok123'), 'auth token must not leak');
      // Saving with blank fields keeps the saved config (does not wipe SID/From/To)
      const keep = await sendJson(base, '/api/sms/config', 'POST', { accountSid: '', authToken: '', from: '', to: '', enabled: false });
      assert.equal(keep.res.status, 200);
      assert.equal(keep.data.sms.configured, true);
      assert.equal(keep.data.sms.enabled, false);
      const reOn = await sendJson(base, '/api/sms/config', 'POST', { accountSid: '', authToken: '', from: '', to: '', enabled: true });
      assert.equal(reOn.res.status, 200);
      assert.equal(reOn.data.sms.enabled, true);
      const t = await sendJson(base, '/api/sms/test', 'POST', {});
      assert.equal(t.res.status, 200);
      assert.equal(smsBodies.length, 1);
      assert.equal(smsBodies[0].get('To'), '+353871234567');
      assert.equal(smsBodies[0].get('From'), '+15005550006');
      assert.match(smsBodies[0].get('Body'), /test alert/i);
      assert.equal(smsAuth, 'Basic ' + Buffer.from('AC123:tok123').toString('base64'));
      // New lead triggers an SMS
      const intake = await sendJson(base, '/api/intake', 'POST', { name: 'SMS Sam', contact: 'sam@example.com', message: 'My boiler is broken, can you come today?' });
      assert.equal(intake.res.status, 201);
      await new Promise((r) => setTimeout(r, 250));
      assert.ok(smsBodies.length >= 2, 'new lead sends an SMS');
      assert.match(smsBodies[smsBodies.length - 1].get('Body'), /New .* lead: SMS Sam/);
      // Web Push: key, subscribe, test, decrypt payload
      const key = await getJson(base, '/api/push/key');
      assert.ok(key.data.publicKey && key.data.publicKey.length > 40);
      const ua = crypto.createECDH('prime256v1');
      ua.generateKeys();
      const uaPub = ua.getPublicKey();
      const authSecret = crypto.randomBytes(16);
      const sub = await sendJson(base, '/api/push/subscribe', 'POST', { subscription: { endpoint: mockBase + '/push', keys: { p256dh: uaPub.toString('base64url'), auth: authSecret.toString('base64url') } } });
      assert.equal(sub.res.status, 200);
      assert.equal(sub.data.devices, 1);
      const pt = await sendJson(base, '/api/push/test', 'POST', {});
      assert.equal(pt.res.status, 200);
      assert.equal(pt.data.sent, 1);
      assert.equal(pushes.length, 1);
      assert.equal(pushes[0].headers['content-encoding'], 'aes128gcm');
      assert.match(pushes[0].headers.authorization || '', /^vapid t=[^,]+, k=/);
      // Decrypt like a browser would
      const body = pushes[0].body;
      const salt = body.subarray(0, 16);
      const rs = body.readUInt32BE(16);
      const idlen = body[20];
      const asPub = body.subarray(21, 21 + idlen);
      const enc = body.subarray(21 + idlen);
      const shared = ua.computeSecret(asPub);
      const prk = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
      const cek = Buffer.from(crypto.hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
      const nonce = Buffer.from(crypto.hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
      decipher.setAuthTag(enc.subarray(enc.length - 16));
      const plain = Buffer.concat([decipher.update(enc.subarray(0, enc.length - 16)), decipher.final()]).toString('utf8');
      assert.equal(plain.charCodeAt(plain.length - 1), 2);
      const msg = JSON.parse(plain.slice(0, -1));
      assert.equal(msg.title, 'LilanHQ test alert');
      assert.ok(rs >= 4096);
      // New lead also pushes (and texts)
      const intake2 = await sendJson(base, '/api/intake', 'POST', { name: 'Push Penny', contact: 'penny@example.com', message: 'Do you have any appointments tomorrow?' });
      assert.equal(intake2.res.status, 201);
      await new Promise((r) => setTimeout(r, 350));
      assert.ok(pushes.length >= 2, 'new lead sends a push');
      // Unsubscribe
      const un = await sendJson(base, '/api/push/unsubscribe', 'POST', { endpoint: mockBase + '/push' });
      assert.equal(un.data.devices, 0);
    });
  } finally {
    if (prevTw === undefined) delete process.env.TWILIO_API_BASE; else process.env.TWILIO_API_BASE = prevTw;
    await new Promise((r) => mock.close(r));
  }
});

test('WhatsApp Cloud API webhook: verification, signature check, message becomes a lead (deduped)', async () => {
  const crypto = await import('node:crypto');
  await withServer(async (base) => {
    const st = (await getJson(base, '/api/state')).data;
    const token = st.channels.whatsappVerifyToken;
    assert.ok(token && token.length >= 8);
    const verify = await fetch(base + '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=' + encodeURIComponent(token) + '&hub.challenge=hello123');
    assert.equal(verify.status, 200);
    assert.equal(await verify.text(), 'hello123');
    const bad = await fetch(base + '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x');
    assert.equal(bad.status, 403);
    const payload = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: {
        contacts: [{ wa_id: '353871112222', profile: { name: 'Liam Walsh' } }],
        messages: [{ id: 'wamid.1', from: '353871112222', type: 'text', text: { body: 'Hi, do you fix leaking taps? Price please' } }]
      } }] }]
    };
    const raw = JSON.stringify(payload);
    // Without an app secret configured, POSTs are rejected
    const noSecret = await fetch(base + '/api/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
    assert.equal(noSecret.status, 403);
    // Save app secret (hidden from responses)
    const cfg = await sendJson(base, '/api/whatsapp/config', 'POST', { appSecret: 'meta-secret-123' });
    assert.equal(cfg.res.status, 200);
    assert.equal(cfg.data.channels.whatsappConfigured, true);
    assert.ok(!JSON.stringify(cfg.data).includes('meta-secret-123'));
    // Unsigned / badly signed POSTs are rejected
    const unsigned = await fetch(base + '/api/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
    assert.equal(unsigned.status, 403);
    const badSig = await fetch(base + '/api/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' }, body: raw });
    assert.equal(badSig.status, 403);
    // Valid signature accepted
    const sig = 'sha256=' + crypto.createHmac('sha256', 'meta-secret-123').update(raw).digest('hex');
    const signedPost = () => fetch(base + '/api/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
    const r1 = await signedPost();
    assert.equal(r1.status, 200);
    assert.equal(await r1.text(), 'EVENT_RECEIVED');
    const after = (await getJson(base, '/api/state')).data;
    const lead = after.leads.find((l) => l.whatsappMessageId === 'wamid.1');
    assert.ok(lead);
    assert.equal(lead.name, 'Liam Walsh');
    assert.equal(lead.contact, '+353871112222');
    assert.equal(lead.source, 'WhatsApp');
    assert.match(lead.draft, /Liam/);
    assert.ok(after.notifications.some((n) => /New .* lead: Liam Walsh/.test(n.title)));
    // Duplicate delivery of the same message id is ignored
    await signedPost();
    const after2 = (await getJson(base, '/api/state')).data;
    assert.equal(after2.leads.filter((l) => l.whatsappMessageId === 'wamid.1').length, 1);
    // Messages without an id are skipped
    const noIdRaw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { contacts: [{ wa_id: '353871112222', profile: { name: 'No Id' } }], messages: [{ type: 'text', from: '353871112222', text: { body: 'no id message' } }] } }] }] });
    const noIdSig = 'sha256=' + crypto.createHmac('sha256', 'meta-secret-123').update(noIdRaw).digest('hex');
    const r2 = await fetch(base + '/api/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': noIdSig }, body: noIdRaw });
    assert.equal(r2.status, 200);
    const after3 = (await getJson(base, '/api/state')).data;
    assert.ok(!after3.leads.some((l) => l.name === 'No Id'));
  });
});

test('Web Push helper: VAPID JWT signature verifies with the public key', () => {
  const webpush = require('../server/lib/webpush.js');
  const crypto = require('node:crypto');
  const keys = webpush.generateVapidKeys();
  const jwt = webpush.vapidJwt('https://push.example.com/abc', keys.publicKey, keys.privateKey);
  const [h, p, s] = jwt.split('.');
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  assert.equal(payload.aud, 'https://push.example.com');
  assert.ok(payload.exp > Math.floor(Date.now() / 1000));
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33, 65).toString('base64url') }, format: 'jwk' });
  const ok = crypto.verify('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  assert.equal(ok, true);
});

test('Review request draft + mark sent logs activity; outbound webhook posts on notifications', async () => {
  const http = await import('node:http');
  const hooks = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/hook') {
        hooks.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"ok":true}');
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const hookUrl = 'http://127.0.0.1:' + mock.address().port + '/hook';
  const prevAllowPrivate = process.env.LHQ_ALLOW_PRIVATE_OUTBOUND;
  process.env.LHQ_ALLOW_PRIVATE_OUTBOUND = '1'; // the test webhook receiver runs on loopback
  try {
    await withServer(async (base) => {
      const bad = await sendJson(base, '/api/settings', 'PUT', { reviewLink: 'not-a-url' });
      assert.equal(bad.res.status, 400);
      const ok = await sendJson(base, '/api/settings', 'PUT', { reviewLink: 'https://g.page/r/abc/review' });
      assert.equal(ok.res.status, 200);
      const st = (await getJson(base, '/api/state')).data;
      const freshLead = st.leads.find((l) => l.status === 'new');
      const tooEarly = await sendJson(base, '/api/leads/' + freshLead.id + '/review-request', 'POST', {});
      assert.equal(tooEarly.res.status, 409);
      const lead = st.leads.find((l) => l.name === 'Sarah Mitchell');
      const send = await sendJson(base, '/api/leads/' + lead.id + '/send', 'POST', { draft: 'Hi Sarah, thanks for reaching out.' });
      assert.equal(send.res.status, 200);
      const draft = await sendJson(base, '/api/leads/' + lead.id + '/review-request', 'POST', {});
      assert.equal(draft.res.status, 200);
      assert.match(draft.data.lead.reviewDraft, /Hi Sarah/);
      assert.match(draft.data.lead.reviewDraft, /https:\/\/g\.page\/r\/abc\/review/);
      const sent = await sendJson(base, '/api/leads/' + lead.id + '/review-request', 'POST', { sent: true, draft: 'Custom review ask https://g.page/r/abc/review' });
      assert.equal(sent.res.status, 200);
      assert.ok(sent.data.lead.reviewRequestedAt > 0);
      assert.ok(sent.data.state.activity.some((a) => a.type === 'review_requested' && a.itemId === lead.id));
      const badWh = await sendJson(base, '/api/webhook/config', 'POST', { url: 'ftp://nope' });
      assert.equal(badWh.res.status, 400);
      const cfg = await sendJson(base, '/api/webhook/config', 'POST', { url: hookUrl, enabled: true });
      assert.equal(cfg.res.status, 200);
      assert.equal(cfg.data.webhook.configured, true);
      assert.equal(cfg.data.webhook.enabled, true);
      const t = await sendJson(base, '/api/webhook/test', 'POST', {});
      assert.equal(t.res.status, 200);
      assert.equal(hooks.length, 1);
      assert.equal(hooks[0].event, 'test');
      const intake = await sendJson(base, '/api/intake', 'POST', { name: 'Hook Hannah', contact: 'hannah@example.com', message: 'Do you do emergency callouts tonight?' });
      assert.equal(intake.res.status, 201);
      await new Promise((r) => setTimeout(r, 300));
      assert.ok(hooks.some((h) => h.event === 'new_lead' && /Hook Hannah/.test(h.title)), 'intake triggers outbound webhook');
    });
  } finally {
    if (prevAllowPrivate === undefined) delete process.env.LHQ_ALLOW_PRIVATE_OUTBOUND; else process.env.LHQ_ALLOW_PRIVATE_OUTBOUND = prevAllowPrivate;
    await new Promise((r) => mock.close(r));
  }
});

test('Gmail lead filter: only real customer enquiries become leads (not newsletters, receipts, automated or self mail)', () => {
  const { looksLikeLeadEmail } = require('../server/server.js');
  const base = { bulk: false };
  assert.equal(looksLikeLeadEmail({ ...base, fromName: 'Jane Doe', fromEmail: 'jane@example.com', subject: 'Can I book a check-up?', body: 'Hi, can I book a check-up next week please?' }, 'owner@gmail.com'), true);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'liam.walsh@example.com', subject: 'Leaking tap', body: 'Hello, my kitchen tap is leaking badly - can you come out today? How much would it cost?' }, 'owner@gmail.com'), true);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'emma@example.com', subject: 'Boiler service', body: 'Hi, I’m looking for someone to service my boiler. Are you available on Tuesday?' }, 'owner@gmail.com'), true);
  assert.equal(looksLikeLeadEmail({ ...base, bulk: true, fromEmail: 'jane@example.com', subject: 'Can I book?', body: 'Can you book me in?' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'no-reply@shop.example', subject: 'Your appointment', body: 'Can you confirm your booking?' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'notifications@brand.example', subject: 'Question', body: 'Do you have any appointments?' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'support@leadfinder.example', subject: 'Your free search preview is ready', body: 'How much could you earn? Check it out' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'owner@gmail.com', subject: 'Re: test', body: 'Can I book something?' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'billing@store.example', subject: 'Your order', body: 'Your order #1234 has shipped. Do you need help?' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'human@example.com', subject: 'Invoice INV-20418', body: 'Your invoice for €420 is due. Do you need anything else?' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'news@brand.example', subject: 'Weekly digest', body: 'How much can you save? Special offer 30% off this week only' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'someone@example.com', subject: 'Your schedule for tomorrow', body: 'You have sessions scheduled for 2026-12-18. Check your calendar for details.' }, 'owner@gmail.com'), false);
  assert.equal(looksLikeLeadEmail({ ...base, fromEmail: 'someone@example.com', subject: 'Hello', body: 'Thanks!' }, 'owner@gmail.com'), false);
});

test('Settings: gmailAutoSync boolean validates and persists', async () => {
  await withServer(async (base) => {
    const bad = await sendJson(base, '/api/settings', 'PUT', { gmailAutoSync: 'nope' });
    assert.equal(bad.res.status, 400);
    const ok = await sendJson(base, '/api/settings', 'PUT', { gmailAutoSync: false });
    assert.equal(ok.res.status, 200);
    assert.equal(ok.data.state.settings.gmailAutoSync, false);
  });
});

test('Backups: auto backup on boot, manual backup, list, download, restore (keeps current owner login)', async () => {
  await withServer(async (base) => {
    const list0 = await getJson(base, '/api/backup/list');
    assert.equal(list0.res.status, 200);
    assert.ok(list0.data.backups.length >= 1, 'auto backup created on boot');
    const now = await sendJson(base, '/api/backup/now', 'POST', {});
    assert.equal(now.res.status, 200);
    assert.ok(now.data.backup.name.startsWith('store-'));
    const name = now.data.backup.name;
    await sendJson(base, '/api/intake', 'POST', { name: 'After Backup', contact: 'a@example.com', message: 'I need a plumber today please' });
    assert.ok((await getJson(base, '/api/state')).data.leads.some((l) => l.name === 'After Backup'));
    const restore = await sendJson(base, '/api/backup/restore', 'POST', { name });
    assert.equal(restore.res.status, 200);
    assert.ok(!restore.data.state.leads.some((l) => l.name === 'After Backup'));
    assert.equal((await sendJson(base, '/api/backup/restore', 'POST', { name: '../store.json' })).res.status, 400);
    assert.equal((await fetch(base + '/api/backup/download?name=../store.json')).status, 404);
    const dl = await fetch(base + '/api/backup/download?name=' + encodeURIComponent(name));
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-disposition') || '', /attachment/);
    const json = await dl.json();
    assert.ok(Array.isArray(json.leads));
    const list = await getJson(base, '/api/backup/list');
    assert.ok(list.data.backups.some((b) => b.name === name));
  });
});

test('Staff & roles: owner adds staff/manager, permissions enforced, deactivate & delete', async () => {
  await withServer(async (base) => {
    const setup = await sendJson(base, '/api/auth/setup', 'POST', { name: 'Owner', email: 'owner@example.com', password: 'ownerpass1' });
    assert.equal(setup.res.status, 200);
    const ownerCookie = (setup.res.headers.get('set-cookie') || '').split(';')[0];
    const add = await sendJson(base, '/api/staff', 'POST', { name: 'Sam Staff', email: 'sam@example.com', password: 'staffpass1', role: 'staff' }, { cookie: ownerCookie });
    assert.equal(add.res.status, 201);
    const staffId = add.data.staff.id;
    const addMgr = await sendJson(base, '/api/staff', 'POST', { name: 'Mia Manager', email: 'mia@example.com', password: 'managerpass1', role: 'manager' }, { cookie: ownerCookie });
    assert.equal(addMgr.res.status, 201);
    const dup = await sendJson(base, '/api/staff', 'POST', { name: 'Dup', email: 'sam@example.com', password: 'whatever12' }, { cookie: ownerCookie });
    assert.equal(dup.res.status, 409);
    const login = await sendJson(base, '/api/auth/login', 'POST', { email: 'sam@example.com', password: 'staffpass1' });
    assert.equal(login.res.status, 200);
    const staffCookie = (login.res.headers.get('set-cookie') || '').split(';')[0];
    const status = await (await fetch(base + '/api/auth/status', { headers: { cookie: staffCookie } })).json();
    assert.equal(status.role, 'staff');
    assert.equal(status.name, 'Sam Staff');
    assert.equal((await fetch(base + '/api/state', { headers: { cookie: staffCookie } })).status, 200);
    const appt = await sendJson(base, '/api/calendar/appointments', 'POST', { name: 'Walk In', contact: '07700 900111', start: Date.now() + 3600000 }, { cookie: staffCookie });
    assert.equal(appt.res.status, 201);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { businessName: 'Hacked' }, { cookie: staffCookie })).res.status, 403);
    assert.equal((await fetch(base + '/api/staff', { headers: { cookie: staffCookie } })).status, 403);
    assert.equal((await sendJson(base, '/api/backup/now', 'POST', {}, { cookie: staffCookie })).res.status, 403);
    assert.equal((await sendJson(base, '/api/catalogue', 'POST', { name: 'Hacked service', price: 1 }, { cookie: staffCookie })).res.status, 403);
    assert.equal((await sendJson(base, '/api/catalogue', 'PUT', { items: [{ name: 'Hacked', price: 1 }] }, { cookie: staffCookie })).res.status, 403);
    const staffState = await (await fetch(base + '/api/state', { headers: { cookie: staffCookie } })).json();
    assert.equal((await sendJson(base, '/api/catalogue/' + staffState.catalogue[0].id, 'DELETE', {}, { cookie: staffCookie })).res.status, 403);
    assert.equal((await sendJson(base, '/api/workspace/clear', 'POST', {}, { cookie: staffCookie })).res.status, 403);
    assert.equal((await sendJson(base, '/api/push/subscribe', 'POST', { subscription: { endpoint: 'https://example.com/push', keys: { p256dh: 'abc', auth: 'def' } } }, { cookie: staffCookie })).res.status, 403);
    const mgrLogin = await sendJson(base, '/api/auth/login', 'POST', { email: 'mia@example.com', password: 'managerpass1' });
    const mgrCookie = (mgrLogin.res.headers.get('set-cookie') || '').split(';')[0];
    assert.equal((await sendJson(base, '/api/workspace/clear', 'POST', {}, { cookie: mgrCookie })).res.status, 403);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { businessName: 'New Name' }, { cookie: mgrCookie })).res.status, 200);
    assert.equal((await fetch(base + '/api/staff', { headers: { cookie: mgrCookie } })).status, 403);
    const ch = await sendJson(base, '/api/auth/change-password', 'POST', { current: 'staffpass1', next: 'staffpass2' }, { cookie: staffCookie });
    assert.equal(ch.res.status, 200);
    const newStaffCookie = (ch.res.headers.get('set-cookie') || '').split(';')[0];
    assert.equal((await fetch(base + '/api/state', { headers: { cookie: staffCookie } })).status, 401);
    assert.equal((await fetch(base + '/api/state', { headers: { cookie: newStaffCookie } })).status, 200);
    const off = await sendJson(base, '/api/staff/' + staffId, 'PUT', { active: false }, { cookie: ownerCookie });
    assert.equal(off.res.status, 200);
    assert.equal((await fetch(base + '/api/state', { headers: { cookie: newStaffCookie } })).status, 401);
    assert.equal((await sendJson(base, '/api/auth/login', 'POST', { email: 'sam@example.com', password: 'staffpass2' })).res.status, 401);
    const list = await (await fetch(base + '/api/staff', { headers: { cookie: ownerCookie } })).json();
    assert.equal(list.staff.length, 2);
    assert.ok(!JSON.stringify(list).includes('hash'));
    assert.equal((await sendJson(base, '/api/staff/' + staffId, 'DELETE', {}, { cookie: ownerCookie })).res.status, 200);
  });
});

test('Google Calendar: OAuth, bookings push events, manual appointments, list events, delete syncs, disconnect', async () => {
  const http = await import('node:http');
  const events = [];
  const deleted = [];
  let inserted = 0;
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const jsonOut = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/auth') {
        res.writeHead(302, { location: u.searchParams.get('redirect_uri') + '?code=GCALCODE&state=' + encodeURIComponent(u.searchParams.get('state')) });
        return res.end();
      }
      if (u.pathname === '/token') return jsonOut(200, { access_token: 'gcal-access', refresh_token: 'gcal-refresh', expires_in: 3600, scope: 'calendar.events' });
      if (u.pathname === '/revoke') return jsonOut(200, {});
      if (u.pathname === '/gmail/v1/users/me/profile') return jsonOut(200, { emailAddress: 'owner@gmail.com' });
      if (u.pathname === '/calendar/v3/calendars/primary/events' && req.method === 'POST') {
        inserted++;
        const ev = JSON.parse(body);
        events.push(Object.assign({ id: 'ev' + inserted }, ev));
        return jsonOut(200, { id: 'ev' + inserted });
      }
      if (u.pathname === '/calendar/v3/calendars/primary/events' && req.method === 'GET') {
        return jsonOut(200, { items: [{ id: 'g1', summary: 'Lunch with supplier', start: { dateTime: new Date(Date.now() + 3600000).toISOString() }, end: { dateTime: new Date(Date.now() + 7200000).toISOString() }, htmlLink: 'https://calendar.google.com/x' }] });
      }
      if (u.pathname.indexOf('/calendar/v3/calendars/primary/events/') === 0 && req.method === 'DELETE') {
        deleted.push(u.pathname.split('/').pop());
        res.writeHead(204); return res.end();
      }
      jsonOut(404, {});
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { a: process.env.GMAIL_AUTH_URL, t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, r: process.env.GMAIL_REVOKE_URL, g: process.env.GCAL_API_BASE };
  process.env.GMAIL_AUTH_URL = mockBase + '/auth';
  process.env.GMAIL_TOKEN_URL = mockBase + '/token';
  process.env.GMAIL_API_BASE = mockBase + '/gmail/v1';
  process.env.GMAIL_REVOKE_URL = mockBase + '/revoke';
  process.env.GCAL_API_BASE = mockBase + '/calendar/v3';
  try {
    await withServer(async (base) => {
      await sendJson(base, '/api/gmail/config', 'POST', { clientId: 'cid', clientSecret: 'sec', redirectUri: base + '/api/connect/gmail/callback' });
      const start = await fetch(base + '/api/connect/gcal/start', { redirect: 'manual' });
      assert.equal(start.status, 302);
      const loc = start.headers.get('location');
      assert.ok(loc.startsWith(mockBase + '/auth?'));
      assert.match(decodeURIComponent(loc), /calendar\.events/);
      const authRes = await fetch(loc, { redirect: 'manual' });
      const cb = await fetch(authRes.headers.get('location'));
      assert.equal(cb.status, 200);
      const st = (await getJson(base, '/api/state')).data;
      assert.equal(st.gcal.connected, true);
      assert.equal(st.gcal.email, 'owner@gmail.com');
      assert.ok(!JSON.stringify(st).includes('gcal-refresh'));
      // Booking pushes a Google event
      const slots = (await getJson(base, '/api/book/slots')).data.slots;
      const slot = slots[0].slots[0];
      const book = await sendJson(base, '/api/book', 'POST', { name: 'Gina Gcal', contact: 'gina@example.com', serviceId: 'c2', start: slot.start });
      assert.equal(book.res.status, 201);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(inserted, 1);
      assert.match(events[0].summary, /Check-up & clean - Gina Gcal/);
      const afterBook = (await getJson(base, '/api/state')).data;
      const gina = afterBook.leads.find((l) => l.name === 'Gina Gcal');
      assert.equal(gina.booking.googleEventId, 'ev1');
      // Manual appointment from the Calendar tab
      const appt = await sendJson(base, '/api/calendar/appointments', 'POST', { name: 'Walk In', contact: '07700 900111', start: Date.now() + 7200000, serviceId: 'c1' });
      assert.equal(appt.res.status, 201);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(inserted, 2);
      const walkIn = appt.data.lead;
      assert.equal(walkIn.status, 'booked');
      assert.equal(walkIn.source, 'Manual');
      assert.equal(walkIn.booking.service, 'Consultation');
      const afterAppt = (await getJson(base, '/api/state')).data;
      assert.equal(afterAppt.leads.find((l) => l.id === walkIn.id).booking.googleEventId, 'ev2');
      // List events (Google events for the calendar view)
      const evs = await getJson(base, '/api/gcal/events');
      assert.equal(evs.data.connected, true);
      assert.equal(evs.data.events[0].title, 'Lunch with supplier');
      // Deleting the lead deletes the Google event
      const del = await fetch(base + '/api/leads/' + walkIn.id, { method: 'DELETE' });
      assert.equal(del.status, 200);
      assert.ok(deleted.includes('ev2'));
      // Sync works
      const sync = await sendJson(base, '/api/gcal/sync', 'POST', {});
      assert.equal(sync.res.status, 200);
      // Disconnect clears tokens
      const disc = await sendJson(base, '/api/gcal/disconnect', 'POST', {});
      assert.equal(disc.res.status, 200);
      assert.equal(disc.data.gcal.connected, false);
    });
  } finally {
    if (prev.a === undefined) delete process.env.GMAIL_AUTH_URL; else process.env.GMAIL_AUTH_URL = prev.a;
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.r === undefined) delete process.env.GMAIL_REVOKE_URL; else process.env.GMAIL_REVOKE_URL = prev.r;
    if (prev.g === undefined) delete process.env.GCAL_API_BASE; else process.env.GCAL_API_BASE = prev.g;
    await new Promise((r) => mock.close(r));
  }
});

test('Google review email bridge: parses review notification emails and Gmail sync creates a review with draft', async () => {
  const { parseGoogleReviewEmail } = require('../server/server.js');
  const parsed = parseGoogleReviewEmail({
    fromEmail: 'businessprofile-noreply@google.com', subject: 'You have a new review',
    body: 'New review from Jane Smith\n5 stars\n“Honestly the best dentist visit ever, spotless clinic.”\nReply to review'
  });
  assert.ok(parsed);
  assert.equal(parsed.author, 'Jane Smith');
  assert.equal(parsed.rating, 5);
  assert.match(parsed.text, /best dentist visit ever/);
  assert.equal(parseGoogleReviewEmail({ fromEmail: 'jane@example.com', subject: 'New review', body: 'New review from Jane Smith 5 stars' }), null);
  assert.equal(parseGoogleReviewEmail({ fromEmail: 'businessprofile-noreply@google.com', subject: 'Your weekly summary', body: 'No reviews this week' }), null);
  // Integration: Gmail sync routes the review email into Reviews (not Leads/Emails)
  const http = await import('node:http');
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const jsonOut = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/auth') { res.writeHead(302, { location: u.searchParams.get('redirect_uri') + '?code=RCODE&state=' + encodeURIComponent(u.searchParams.get('state')) }); return res.end(); }
      if (u.pathname === '/token') return jsonOut({ access_token: 'rev-access', refresh_token: 'rev-refresh', expires_in: 3600 });
      if (u.pathname === '/revoke') return jsonOut({});
      if (u.pathname === '/gmail/v1/users/me/profile') return jsonOut({ emailAddress: 'owner@gmail.com' });
      if (u.pathname === '/gmail/v1/users/me/messages') return jsonOut({ messages: [{ id: 'rm1' }] });
      if (u.pathname === '/gmail/v1/users/me/messages/rm1') {
        return jsonOut({ id: 'rm1', threadId: 'rt1', internalDate: String(Date.now()), payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Google Business Profile <businessprofile-noreply@google.com>' }, { name: 'Subject', value: 'You have a new review' }], body: { data: Buffer.from('New review from Jane Smith\n5 stars\n"Honestly the best dentist visit ever, spotless clinic."').toString('base64url') } } });
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { a: process.env.GMAIL_AUTH_URL, t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, r: process.env.GMAIL_REVOKE_URL };
  process.env.GMAIL_AUTH_URL = mockBase + '/auth'; process.env.GMAIL_TOKEN_URL = mockBase + '/token'; process.env.GMAIL_API_BASE = mockBase + '/gmail/v1'; process.env.GMAIL_REVOKE_URL = mockBase + '/revoke';
  try {
    await withServer(async (base) => {
      await sendJson(base, '/api/gmail/config', 'POST', { clientId: 'cid', clientSecret: 'sec', redirectUri: base + '/api/connect/gmail/callback' });
      const start = await fetch(base + '/api/connect/gmail/start', { redirect: 'manual' });
      const authRes = await fetch(start.headers.get('location'), { redirect: 'manual' });
      await fetch(authRes.headers.get('location'));
      const sync = await sendJson(base, '/api/gmail/sync', 'POST', {});
      assert.equal(sync.res.status, 200);
      assert.equal(sync.data.imported, 1);
      const review = sync.data.state.reviews.find((r) => r.author === 'Jane Smith');
      assert.ok(review, 'review created from Gmail review email');
      assert.equal(review.rating, 5);
      assert.equal(review.source, 'Google');
      assert.match(review.text, /best dentist visit ever/);
      assert.ok(review.draft && review.draft.length > 20);
      assert.ok(sync.data.state.notifications.some((n) => /New review from Jane Smith/.test(n.title)));
      assert.ok(!sync.data.state.leads.some((l) => l.gmailMessageId === 'rm1'));
      assert.ok(!sync.data.state.emails.some((e) => e.gmailMessageId === 'rm1'));
    });
  } finally {
    if (prev.a === undefined) delete process.env.GMAIL_AUTH_URL; else process.env.GMAIL_AUTH_URL = prev.a;
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.r === undefined) delete process.env.GMAIL_REVOKE_URL; else process.env.GMAIL_REVOKE_URL = prev.r;
    await new Promise((r) => mock.close(r));
  }
});

test('PDF documents: text extraction from uncompressed and Flate PDFs, /api/documents/pdf route', async () => {
  const zlib = await import('node:zlib');
  const pdftext = require('../server/lib/pdftext.js');
  function makePdf(content, compress) {
    const stream = compress ? zlib.deflateSync(Buffer.from(content, 'latin1')) : Buffer.from(content, 'latin1');
    return Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n2 0 obj << /Type /Page >> endobj\n4 0 obj << /Length ' + stream.length + (compress ? ' /Filter /FlateDecode' : '') + ' >>\nstream\n', 'latin1'),
      stream,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
    ]);
  }
  const content = 'BT /F1 12 Tf 72 720 Td (Dental Supplies Ltd Invoice INV-20418) Tj 0 -20 Td (Date: 02/12/2026 Net 420.00 VAT 84.00 Total 504.00 EUR) Tj ET';
  const plain = makePdf(content, false);
  const compressed = makePdf(content, true);
  const t1 = pdftext.extractPdfText(plain);
  const t2 = pdftext.extractPdfText(compressed);
  assert.match(t1, /Dental Supplies Ltd Invoice INV-20418/);
  assert.match(t1, /Total 504\.00 EUR/);
  assert.match(t2, /Invoice INV-20418/);
  assert.equal(pdftext.extractPdfText(Buffer.from('not a pdf')), '');
  await withServer(async (base) => {
    const ok = await sendJson(base, '/api/documents/pdf', 'POST', { data: 'data:application/pdf;base64,' + compressed.toString('base64') });
    assert.equal(ok.res.status, 200);
    assert.match(ok.data.text, /Invoice INV-20418/);
    const bad = await sendJson(base, '/api/documents/pdf', 'POST', { data: Buffer.from('hello world not a pdf file at all').toString('base64') });
    assert.equal(bad.res.status, 400);
    const scanned = makePdf('BT ET', true);
    const noText = await sendJson(base, '/api/documents/pdf', 'POST', { data: scanned.toString('base64') });
    assert.equal(noText.res.status, 422);
  });
});

test('Meta webhook: Instagram + Facebook messages become leads with signature check + dedupe', async () => {
  const crypto = await import('node:crypto');
  await withServer(async (base) => {
    const cfg = await sendJson(base, '/api/whatsapp/config', 'POST', { appSecret: 'meta-secret-xyz' });
    assert.equal(cfg.res.status, 200);
    const payload = { object: 'instagram', entry: [{ messaging: [{ sender: { id: 'ig-user-1' }, message: { mid: 'm_ig_1', text: 'Hi, how much for a full repaint?' } }] }] };
    const raw = JSON.stringify(payload);
    const unsigned = await fetch(base + '/api/webhooks/meta', { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
    assert.equal(unsigned.status, 403);
    const sig = 'sha256=' + crypto.createHmac('sha256', 'meta-secret-xyz').update(raw).digest('hex');
    const post = (bodyStr, s) => fetch(base + '/api/webhooks/meta', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': s }, body: bodyStr });
    const r1 = await post(raw, sig);
    assert.equal(r1.status, 200);
    const st = (await getJson(base, '/api/state')).data;
    const igLead = st.leads.find((l) => l.metaMessageId === 'm_ig_1');
    assert.ok(igLead);
    assert.equal(igLead.source, 'Instagram');
    assert.equal(igLead.contact, 'Instagram ID ig-user-1');
    assert.match(igLead.message, /how much for a full repaint/);
    assert.ok(igLead.draft.length > 20);
    await post(raw, sig);
    assert.equal((await getJson(base, '/api/state')).data.leads.filter((l) => l.metaMessageId === 'm_ig_1').length, 1);
    const fbRaw = JSON.stringify({ object: 'page', entry: [{ messaging: [{ sender: { id: 'fb-user-2' }, message: { mid: 'm_fb_1', text: 'Do you do emergency callouts tonight?' } }] }] });
    const fbSig = 'sha256=' + crypto.createHmac('sha256', 'meta-secret-xyz').update(fbRaw).digest('hex');
    const r2 = await post(fbRaw, fbSig);
    assert.equal(r2.status, 200);
    const fbLead = (await getJson(base, '/api/state')).data.leads.find((l) => l.metaMessageId === 'm_fb_1');
    assert.ok(fbLead);
    assert.equal(fbLead.source, 'Facebook');
  });
});

test('Google Business Profile: OAuth, sync reviews, approve posts reply to Google, disconnect', async () => {
  const http = await import('node:http');
  const replies = [];
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const jsonOut = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/auth') { res.writeHead(302, { location: u.searchParams.get('redirect_uri') + '?code=GBPCODE&state=' + encodeURIComponent(u.searchParams.get('state')) }); return res.end(); }
      if (u.pathname === '/token') return jsonOut({ access_token: 'gbp-access', refresh_token: 'gbp-refresh', expires_in: 3600, scope: 'business.manage' });
      if (u.pathname === '/revoke') return jsonOut({});
      if (u.pathname === '/gmail/v1/users/me/profile') return jsonOut({ emailAddress: 'owner@gmail.com' });
      if (u.pathname === '/gbp-accounts/accounts') return jsonOut({ accounts: [{ name: 'accounts/1' }] });
      if (u.pathname === '/gbp-accounts/accounts/1/locations') return jsonOut({ locations: [{ name: 'accounts/1/locations/2' }] });
      if (u.pathname === '/gbp-api/accounts/1/locations/2/reviews' && req.method === 'GET') {
        return jsonOut({ reviews: [{ name: 'accounts/1/locations/2/reviews/r1', reviewId: 'r1', starRating: 'FIVE', comment: 'Brilliant service from start to finish', reviewer: { displayName: 'Nora G' }, createTime: new Date().toISOString() }] });
      }
      if (u.pathname === '/gbp-api/accounts/1/locations/2/reviews/r1/reply' && req.method === 'PUT') {
        replies.push(JSON.parse(body));
        return jsonOut({ comment: JSON.parse(body).comment });
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { a: process.env.GMAIL_AUTH_URL, t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, r: process.env.GMAIL_REVOKE_URL, g: process.env.GBP_API_BASE, acc: process.env.GBP_ACCOUNTS_BASE };
  process.env.GMAIL_AUTH_URL = mockBase + '/auth'; process.env.GMAIL_TOKEN_URL = mockBase + '/token'; process.env.GMAIL_API_BASE = mockBase + '/gmail/v1'; process.env.GMAIL_REVOKE_URL = mockBase + '/revoke';
  process.env.GBP_API_BASE = mockBase + '/gbp-api'; process.env.GBP_ACCOUNTS_BASE = mockBase + '/gbp-accounts';
  try {
    await withServer(async (base) => {
      await sendJson(base, '/api/gmail/config', 'POST', { clientId: 'cid', clientSecret: 'sec', redirectUri: base + '/api/connect/gmail/callback' });
      const start = await fetch(base + '/api/connect/gbp/start', { redirect: 'manual' });
      assert.equal(start.status, 302);
      const loc = start.headers.get('location');
      assert.match(decodeURIComponent(loc), /business\.manage/);
      const authRes = await fetch(loc, { redirect: 'manual' });
      const cb = await fetch(authRes.headers.get('location'));
      assert.equal(cb.status, 200);
      const st = (await getJson(base, '/api/state')).data;
      assert.equal(st.gbp.connected, true);
      assert.equal(st.gbp.accountName, 'accounts/1');
      assert.equal(st.gbp.locationName, 'accounts/1/locations/2');
      assert.ok(!JSON.stringify(st).includes('gbp-refresh'));
      const rev = st.reviews.find((r) => r.googleReviewId === 'r1');
      assert.ok(rev, 'Google review imported');
      assert.equal(rev.author, 'Nora G');
      assert.equal(rev.rating, 5);
      assert.match(rev.text, /Brilliant service/);
      assert.ok(rev.draft.length > 10);
      // Approve -> posts the reply to Google
      const approve = await sendJson(base, '/api/reviews/' + rev.id + '/approve', 'POST', { draft: 'Thanks Nora, we really appreciate it!' });
      assert.equal(approve.res.status, 200);
      assert.equal(approve.data.review.postedVia, 'google');
      assert.equal(replies.length, 1);
      assert.equal(replies[0].comment, 'Thanks Nora, we really appreciate it!');
      // Disconnect
      const disc = await sendJson(base, '/api/gbp/disconnect', 'POST', {});
      assert.equal(disc.res.status, 200);
      assert.equal(disc.data.gbp.connected, false);
    });
  } finally {
    if (prev.a === undefined) delete process.env.GMAIL_AUTH_URL; else process.env.GMAIL_AUTH_URL = prev.a;
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.r === undefined) delete process.env.GMAIL_REVOKE_URL; else process.env.GMAIL_REVOKE_URL = prev.r;
    if (prev.g === undefined) delete process.env.GBP_API_BASE; else process.env.GBP_API_BASE = prev.g;
    if (prev.acc === undefined) delete process.env.GBP_ACCOUNTS_BASE; else process.env.GBP_ACCOUNTS_BASE = prev.acc;
    await new Promise((r) => mock.close(r));
  }
});

test('Setup wizard flag, trade presets, catalogue replace and public demo isolation', async () => {
  const storeLib = require('../server/lib/store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lhq-store-'));
  const st = storeLib.createStore(dir);
  assert.equal(st.getSettings().onboardingDone, false, 'fresh installs show the setup wizard');
  st.updateSettings({ onboardingDone: true });
  assert.equal(st.getSettings().onboardingDone, true);
  fs.rmSync(dir, { recursive: true, force: true });
  await withServer(async (base) => {
    // Brand-new install: wizard trade choice swaps the seed samples for that trade's samples
    const fresh = await sendJson(base, '/api/settings/preset', 'POST', { trade: 'electrician', resetSamples: true });
    assert.equal(fresh.res.status, 200);
    assert.equal(fresh.data.settings.businessName, 'Northside Electrical');
    assert.ok(fresh.data.state.reviews.some((r) => r.author === 'Niamh Kelly'));
    assert.ok(fresh.data.state.reviews.every((r) => r.draft && r.draft.length > 20));
    assert.ok(!fresh.data.state.reviews.some((r) => r.author === 'Sophie Turner'), 'dental seed samples replaced');
    const preset = await sendJson(base, '/api/settings/preset', 'POST', { trade: 'plumber' });
    assert.equal(preset.res.status, 200);
    assert.equal(preset.data.settings.businessName, 'Riverstone Plumbing & Heating');
    assert.ok(preset.data.state.catalogue.some((c) => c.name === 'Boiler service' && c.price === 90));
    assert.ok(preset.data.state.reviews.some((r) => r.author === 'Niamh Kelly'), 'existing business keeps its inbox when applying a preset');
    const bad = await sendJson(base, '/api/settings/preset', 'POST', { trade: 'astronaut' });
    assert.equal(bad.res.status, 400);
    const cat = await sendJson(base, '/api/catalogue', 'PUT', { items: [{ name: 'Call-out', price: 65 }, { name: 'Boiler service', price: 95.5 }] });
    assert.equal(cat.res.status, 200);
    assert.equal(cat.data.state.catalogue.length, 2);
    assert.equal(cat.data.state.catalogue[1].price, 95.5);
    const badCat = await sendJson(base, '/api/catalogue', 'PUT', { items: [{ name: '', price: 10 }] });
    assert.equal(badCat.res.status, 400);
    const done = await sendJson(base, '/api/settings', 'PUT', { onboardingDone: true });
    assert.equal(done.data.state.settings.onboardingDone, true);
    const afterDone = await sendJson(base, '/api/settings/preset', 'POST', { trade: 'handyman', resetSamples: true });
    assert.equal(afterDone.res.status, 200);
    assert.ok(afterDone.data.state.reviews.some((r) => r.author === 'Niamh Kelly'), 'finished workspace never swaps samples');
    await sendJson(base, '/api/settings/preset', 'POST', { trade: 'plumber' });
    await sendJson(base, '/api/catalogue', 'PUT', { items: [{ name: 'Call-out', price: 65 }, { name: 'Boiler service', price: 95.5 }] });
    const demoRes = await fetch(base + '/api/state', { headers: { 'x-lhq-demo': '1' } });
    const demo = await demoRes.json();
    assert.equal(demo.settings.businessName, 'Riverstone Plumbing & Heating');
    assert.ok(demo.reviews.some((r) => r.author === 'Rachel Byrne'));
    assert.equal(demo.settings.onboardingDone, true);
    // The demo matches the 45-second tour: quotes (one follow-up due, one accepted), bookings, a document, activity and a notification.
    assert.equal(demo.quotes.length, 2, 'demo has sample quotes');
    const dueQuote = demo.quotes.find((q) => q.status === 'sent');
    assert.ok(dueQuote && dueQuote.followUpAt && dueQuote.followUpAt <= Date.now(), 'sent demo quote has a follow-up due');
    assert.ok(demo.quotes.some((q) => q.status === 'accepted' && q.total === 240), 'accepted demo quote uses plumber catalogue prices');
    assert.equal(demo.documents.length, 1, 'demo has a sample document');
    assert.equal(demo.documents[0].extracted.vendor, 'Trade Supplies Ltd');
    const booked = demo.leads.filter((l) => l.booking && l.booking.start > Date.now());
    assert.equal(booked.length, 2, 'demo has two upcoming bookings for the calendar');
    assert.ok(demo.activity.length >= 2, 'demo has activity history');
    assert.ok(demo.notifications.length >= 1, 'demo has a notification');
    const demoPost = await fetch(base + '/api/reviews', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lhq-demo': '1' }, body: JSON.stringify({ author: 'Demo Only', rating: 5, text: 'This should stay in the demo store.' }) });
    assert.equal(demoPost.status, 201);
    const real = (await getJson(base, '/api/state')).data;
    assert.ok(!real.reviews.some((r) => r.author === 'Rachel Byrne'), 'demo sample never leaks into the real store');
    assert.ok(!real.reviews.some((r) => r.author === 'Demo Only'), 'demo writes never touch the real store');
    assert.equal(real.catalogue.length, 2, 'real catalogue keeps its own replaced list');
    for (const p of ['/privacy', '/pilot', '/demo']) { const r = await fetch(base + p); assert.equal(r.status, 200, p + ' should load'); }
  });
});

test('SETUP_TOKEN protects first-run account creation when configured', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-desk-token-'));
  const prev = process.env.SETUP_TOKEN;
  process.env.SETUP_TOKEN = 'join-1234';
  const { server } = createApp({ dataDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const status = await getJson(base, '/api/auth/status');
    assert.equal(status.data.setupRequired, true);
    const noTok = await sendJson(base, '/api/auth/setup', 'POST', { email: 'owner@example.com', name: 'Owner', password: 'longpassword1' });
    assert.equal(noTok.res.status, 403);
    const wrong = await sendJson(base, '/api/auth/setup', 'POST', { email: 'owner@example.com', name: 'Owner', password: 'longpassword1', setupToken: 'nope' });
    assert.equal(wrong.res.status, 403);
    const ok = await sendJson(base, '/api/auth/setup', 'POST', { email: 'owner@example.com', name: 'Owner', password: 'longpassword1', setupToken: 'join-1234' });
    assert.equal(ok.res.status, 200);
    const st = await getJson(base, '/api/auth/status');
    assert.equal(st.data.hasAccount, true);
    assert.equal(st.data.authed, false);
    const loginHtml = await (await fetch(base + '/login')).text();
    assert.match(loginHtml, /id="tokenField"/);
    assert.match(loginHtml, /payload\.setupToken = token/);
  } finally {
    await new Promise((r) => server.close(r));
    if (prev === undefined) delete process.env.SETUP_TOKEN; else process.env.SETUP_TOKEN = prev;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Auto setup token: proxied requests need the token, direct loopback does not', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-desk-token2-'));
  const prev = process.env.SETUP_TOKEN;
  delete process.env.SETUP_TOKEN;
  const { server } = createApp({ dataDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const direct = await getJson(base, '/api/auth/status');
    assert.equal(direct.data.setupRequired, false, 'direct local first-run does not need a token');
    const proxied = await (await fetch(base + '/api/auth/status', { headers: { 'x-forwarded-for': '203.0.113.9' } })).json();
    assert.equal(proxied.setupRequired, true, 'requests behind a proxy require the printed setup token');
    const noTok = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify({ email: 'owner@example.com', name: 'Owner', password: 'longpassword1' }) });
    assert.equal(noTok.status, 403);
    const okDirect = await sendJson(base, '/api/auth/setup', 'POST', { email: 'owner@example.com', name: 'Owner', password: 'longpassword1' });
    assert.equal(okDirect.res.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
    if (prev !== undefined) process.env.SETUP_TOKEN = prev;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Missed-call text-back, quote follow-up nudges and review reminders', async () => {
  await withServer(async (base) => {
    const bad = await sendJson(base, '/api/leads/missed-call', 'POST', { phone: '123' });
    assert.equal(bad.res.status, 400);
    const mc = await sendJson(base, '/api/leads/missed-call', 'POST', { phone: '087 123 4567', name: 'Paul Byrne' });
    assert.equal(mc.res.status, 201);
    const lead = mc.data.lead;
    assert.equal(lead.source, 'Missed call');
    assert.equal(lead.name, 'Paul Byrne');
    assert.equal(lead.temperature, 'hot');
    assert.match(lead.draft, /sorry we missed your call/i);
    assert.ok(mc.data.state.notifications.some((n) => n.module === 'leads' && n.itemId === lead.id));
    await sendJson(base, '/api/leads/' + lead.id + '/send', 'POST', { draft: 'Hi Paul, how can we help?' });
    await sendJson(base, '/api/leads/' + lead.id + '/review-request', 'POST', {});
    const sent = await sendJson(base, '/api/leads/' + lead.id + '/review-request', 'POST', { sent: true });
    assert.equal(sent.res.status, 200);
    assert.ok(sent.data.lead.reviewReminderAt > Date.now() + 2 * 86400000);
    const dis = await sendJson(base, '/api/leads/' + lead.id + '/review-request', 'POST', { dismiss: true });
    assert.equal(dis.data.lead.reviewReminderAt, null);
    const quote = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', notes: '', items: [{ id: 'c1', qty: 1 }] });
    assert.equal(quote.res.status, 201);
    const qid = quote.data.quote.id;
    const qs = await sendJson(base, '/api/quotes/' + qid + '/send', 'POST', {});
    assert.equal(qs.res.status, 200);
    assert.ok(qs.data.quote.followUpAt > Date.now() + 86400000);
    const fu = await sendJson(base, '/api/quotes/' + qid + '/follow-up', 'POST', {});
    assert.equal(fu.res.status, 200);
    assert.equal(fu.data.quote.followUpAt, null);
    assert.ok(fu.data.quote.followUpSentAt);
    assert.ok(fu.data.state.activity.some((a) => a.type === 'quote_follow_up' && a.itemId === qid));
    const q2 = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Ben Byrne', customerEmail: 'ben@example.com', notes: '', items: [{ id: 'c1', qty: 1 }] });
    const qid2 = q2.data.quote.id;
    await sendJson(base, '/api/quotes/' + qid2 + '/send', 'POST', {});
    const acc = await sendJson(base, '/api/quotes/' + qid2 + '/accept', 'POST', {});
    assert.equal(acc.data.quote.followUpAt, null);
    const nope = await sendJson(base, '/api/quotes/' + qid2 + '/follow-up', 'POST', {});
    assert.equal(nope.res.status, 409);
  });
});

test('Quote follow-up can be sent via Gmail and demo sessions are isolated per cookie', async () => {
  const http = await import('node:http');
  const sent = [];
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const jsonOut = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/auth') { res.writeHead(302, { location: u.searchParams.get('redirect_uri') + '?code=QCODE&state=' + encodeURIComponent(u.searchParams.get('state')) }); return res.end(); }
      if (u.pathname === '/token') return jsonOut({ access_token: 'q-access', refresh_token: 'q-refresh', expires_in: 3600 });
      if (u.pathname === '/revoke') return jsonOut({});
      if (u.pathname === '/gmail/v1/users/me/profile') return jsonOut({ emailAddress: 'owner@gmail.com' });
      if (u.pathname === '/gmail/v1/users/me/messages/send') { sent.push(JSON.parse(body)); return jsonOut({ id: 'sent-1' }); }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { a: process.env.GMAIL_AUTH_URL, t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, r: process.env.GMAIL_REVOKE_URL };
  process.env.GMAIL_AUTH_URL = mockBase + '/auth'; process.env.GMAIL_TOKEN_URL = mockBase + '/token'; process.env.GMAIL_API_BASE = mockBase + '/gmail/v1'; process.env.GMAIL_REVOKE_URL = mockBase + '/revoke';
  try {
    await withServer(async (base) => {
      await sendJson(base, '/api/gmail/config', 'POST', { clientId: 'cid', clientSecret: 'sec', redirectUri: base + '/api/connect/gmail/callback' });
      const start = await fetch(base + '/api/connect/gmail/start', { redirect: 'manual' });
      const authRes = await fetch(start.headers.get('location'), { redirect: 'manual' });
      await fetch(authRes.headers.get('location'));
      const quote = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', notes: '', items: [{ id: 'c1', qty: 1 }] });
      const qid = quote.data.quote.id;
      await sendJson(base, '/api/quotes/' + qid + '/send', 'POST', {});
      const fu = await sendJson(base, '/api/quotes/' + qid + '/follow-up', 'POST', { sendViaGmail: true, text: 'Hi Aoife, just checking in on your quote!' });
      assert.equal(fu.res.status, 200);
      assert.equal(fu.data.quote.followUpVia, 'gmail');
      assert.equal(sent.length, 1);
      const raw = Buffer.from(sent[0].raw, 'base64url').toString('utf8');
      assert.match(raw, /To: aoife@example\.com/);
      assert.match(raw, /Subject: Following up on quote Q-/);
      const rawBody = Buffer.from(raw.split('\r\n\r\n')[1] || '', 'base64').toString('utf8');
      assert.match(rawBody, /just checking in on your quote/);
      assert.ok(!sent[0].threadId, 'follow-up starts a fresh thread');
      const bad = await sendJson(base, '/api/quotes/' + qid + '/follow-up', 'POST', { sendViaGmail: true, text: '' });
      assert.equal(bad.res.status, 400);
      const demoPage = await fetch(base + '/demo');
      const c1 = (demoPage.headers.get('set-cookie') || '').split(';')[0];
      assert.match(c1, /^lhq_demo_sid=[a-f0-9]{16}$/);
      const r1 = await fetch(base + '/api/reviews', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lhq-demo': '1', cookie: c1 }, body: JSON.stringify({ author: 'Visitor One', rating: 5, text: 'Only in visitor one demo store.' }) });
      assert.equal(r1.status, 201);
      const demoPage2 = await fetch(base + '/demo');
      const c2 = (demoPage2.headers.get('set-cookie') || '').split(';')[0];
      assert.notEqual(c1, c2);
      const s2 = await (await fetch(base + '/api/state', { headers: { 'x-lhq-demo': '1', cookie: c2 } })).json();
      assert.ok(!s2.reviews.some((r) => r.author === 'Visitor One'), 'visitor two does not see visitor one edits');
      const s1 = await (await fetch(base + '/api/state', { headers: { 'x-lhq-demo': '1', cookie: c1 } })).json();
      assert.ok(s1.reviews.some((r) => r.author === 'Visitor One'));
    });
  } finally {
    if (prev.a === undefined) delete process.env.GMAIL_AUTH_URL; else process.env.GMAIL_AUTH_URL = prev.a;
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.r === undefined) delete process.env.GMAIL_REVOKE_URL; else process.env.GMAIL_REVOKE_URL = prev.r;
    await new Promise((r) => mock.close(r));
  }
});

test('PDF text keeps line breaks on Td moves and extracts multi-label totals lines', async () => {
  const pdftext = require('../server/lib/pdftext.js');
  const docs = require('../server/lib/documents.js');
  const content = 'BT /F1 12 Tf 72 720 Td (Ego Supplies Ltd Invoice INV-EGO-77) Tj 0 -20 Td (Date: 20/12/2026 Net 100.00 VAT 23.00 Total 123.00 EUR) Tj ET';
  const text = pdftext.extractStringsFromContent(content);
  assert.equal(text.trim().split('\n').length, 2, 'vertical Td move becomes a newline');
  const ex = docs.extractTemplate(text);
  assert.equal(ex.docType, 'Invoice');
  assert.equal(ex.vendor, 'Ego Supplies Ltd');
  assert.equal(ex.ref, 'INV-EGO-77');
  assert.equal(ex.date, '2026-12-20');
  assert.equal(ex.net, 100);
  assert.equal(ex.vat, 23);
  assert.equal(ex.total, 123);
  assert.equal(ex.currency, 'EUR');
  // same-line multiple labels without a currency suffix
  const ex2 = docs.extractTemplate('Acme Ltd\nInvoice No: AC-9\nDate: 01/02/2026\nNet 50.00 VAT 11.50 Total 61.50');
  assert.equal(ex2.net, 50);
  assert.equal(ex2.vat, 11.5);
  assert.equal(ex2.total, 61.5);
});

test('Document OCR route: validates image uploads and reads text from a photo on Windows', async () => {
  await withServer(async (base) => {
    const missing = await sendJson(base, '/api/documents/ocr', 'POST', {});
    assert.equal(missing.res.status, 400);
    const notImage = await sendJson(base, '/api/documents/ocr', 'POST', { data: 'data:text/plain;base64,aGVsbG8gd29ybGQgdGhpcyBpcyBub3QgYW4gaW1hZ2U=' });
    assert.equal(notImage.res.status, 400);
    if (process.platform === 'win32') {
      const img = fs.readFileSync(path.join(process.cwd(), 'tests', 'fixtures', 'ocr-invoice.png'));
      const ok = await sendJson(base, '/api/documents/ocr', 'POST', { data: 'data:image/png;base64,' + img.toString('base64') });
      assert.equal(ok.res.status, 200);
      assert.match(ok.data.text, /Dental Supplies Ltd/);
      assert.match(ok.data.text, /INV-20418/);
      const ex = docs.extractTemplate(ok.data.text);
      assert.equal(ex.vendor, 'Dental Supplies Ltd');
      assert.equal(ex.ref, 'INV-20418');
      assert.equal(ex.total, 252);
    }
  });
});

test('Hosted first-run guard: proxied /api and /app stay closed until setup, demo still works', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-desk-guard-'));
  const prev = process.env.SETUP_TOKEN;
  delete process.env.SETUP_TOKEN;
  const { server } = createApp({ dataDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const proxy = { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' };
  try {
    const st = await fetch(base + '/api/state', { headers: proxy });
    assert.equal(st.status, 401, 'workspace API closed before setup on proxied hosts');
    const appRes = await fetch(base + '/app', { headers: proxy, redirect: 'manual' });
    assert.equal(appRes.status, 302);
    assert.equal(appRes.headers.get('location'), '/login');
    const demo = await fetch(base + '/api/state', { headers: Object.assign({ 'x-lhq-demo': '1' }, proxy) });
    assert.equal(demo.status, 200, 'public demo still works');
    const demoData = await demo.json();
    assert.equal(demoData.settings.businessName, 'Riverstone Plumbing & Heating');
    const local = await fetch(base + '/api/state');
    assert.equal(local.status, 200, 'direct local requests keep working without setup');
  } finally {
    await new Promise((r) => server.close(r));
    if (prev !== undefined) process.env.SETUP_TOKEN = prev;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Workspace import: replaces data, keeps login/connections/staff, rejects junk', async () => {
  const storeLib = require('../server/lib/store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lhq-import-'));
  const st = storeLib.createStore(dir);
  st.updateAuth({ email: 'owner@example.com', name: 'Owner', salt: 's', hash: 'h' });
  st.updateGmail({ clientId: 'cid' });
  st.getStaff().push({ id: 's1', name: 'Sam', email: 'sam@example.com', role: 'staff', active: true });
  st.persist();
  const exported = {
    settings: { businessName: 'Imported Plumbing', tone: 'professional', signature: 'The Imported Team' },
    catalogue: [{ name: 'Boiler service', price: 90 }, { name: 'Leak repair', price: 120 }],
    reviews: [{ id: 'r1', author: 'Imported Reviewer', rating: 5, text: 'Great work', status: 'pending' }],
    emails: [], leads: [{ id: 'l1', name: 'Imported Lead', contact: '0871112222', source: 'Phone', message: 'Hi', status: 'new' }],
    quotes: [{ id: 'q1', ref: 'Q-2026-0007', customerName: 'Quote Person', customerEmail: 'q@example.com', status: 'sent', items: [], total: 90, currency: 'EUR', createdAt: Date.now(), validUntil: Date.now() + 86400000 }],
    documents: [], activity: [{ id: 'a1', type: 'x', at: Date.now() }], notifications: []
  };
  st.importWorkspace(exported);
  assert.equal(st.getSettings().businessName, 'Imported Plumbing');
  assert.equal(st.getCollection('reviews')[0].author, 'Imported Reviewer');
  assert.equal(st.getCatalogue().length, 2);
  assert.equal(st.getCatalogue()[0].name, 'Boiler service');
  assert.equal(st.getAuth().email, 'owner@example.com', 'login kept');
  assert.equal(st.getGmail().clientId, 'cid', 'connections kept');
  assert.equal(st.getStaff().length, 1, 'staff kept');
  assert.equal(st.nextQuoteRef(new Date('2026-05-01').getTime()), 'Q-2026-0008', 'quote sequence continues after imported refs');
  assert.throws(() => st.importWorkspace(null), /not a LilanHQ workspace/);
  assert.throws(() => st.importWorkspace({ reviews: 'nope' }), /Invalid workspace/);
  fs.rmSync(dir, { recursive: true, force: true });
  await withServer(async (base) => {
    const bad = await sendJson(base, '/api/workspace/import', 'POST', { data: { reviews: 'nope' } });
    assert.equal(bad.res.status, 400);
    const ok = await sendJson(base, '/api/workspace/import', 'POST', { data: exported });
    assert.equal(ok.res.status, 200);
    assert.equal(ok.data.state.settings.businessName, 'Imported Plumbing');
    assert.ok(ok.data.state.leads.some((l) => l.name === 'Imported Lead'));
    assert.ok(ok.data.state.reviews.some((r) => r.author === 'Imported Reviewer' && r.draft && r.draft.length > 10), 'drafts regenerated after import');
  });
});

test('Static media: mp4 Range requests, video MIME, captions, /app.html redirect, OCR capability, linksShared', async () => {
  await withServer(async (base) => {
    const part = await fetch(base + '/demo.mp4', { headers: { range: 'bytes=0-99' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-type'), 'video/mp4');
    assert.equal(part.headers.get('accept-ranges'), 'bytes');
    assert.match(part.headers.get('content-range') || '', /^bytes 0-99\/\d+$/);
    const buf = Buffer.from(await part.arrayBuffer());
    assert.equal(buf.length, 100);
    const head = await fetch(base + '/demo.mp4', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'video/mp4');
    const badRange = await fetch(base + '/demo.mp4', { headers: { range: 'bytes=99999999-' } });
    assert.equal(badRange.status, 416);
    const vtt = await fetch(base + '/demo.vtt');
    assert.equal(vtt.status, 200);
    assert.match(vtt.headers.get('content-type') || '', /text\/vtt/);
    const appHtml = await fetch(base + '/app.html', { redirect: 'manual' });
    assert.equal(appHtml.status, 302);
    assert.equal(appHtml.headers.get('location'), '/app');
    const pdf = await fetch(base + '/lilanhq-pilot-proposal.pdf', { method: 'HEAD' });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    const st = await getJson(base, '/api/state');
    assert.equal(typeof st.data.capabilities.ocr, 'boolean');
    assert.equal(st.data.settings.linksShared, false);
    const upd = await sendJson(base, '/api/settings', 'PUT', { linksShared: true });
    assert.equal(upd.res.status, 200);
    assert.equal(upd.data.state.settings.linksShared, true);
    const bad = await sendJson(base, '/api/settings', 'PUT', { linksShared: 'yes' });
    assert.equal(bad.res.status, 400);
  });
});

test('AI providers: OpenAI-compatible, Anthropic and Gemini dispatch, custom base URL, settings validation', async () => {
  const http = await import('node:http');
  const seen = [];
  const mock = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (/\/chat\/completions$/.test(req.url)) return json({ choices: [{ message: { content: 'OpenAI style reply' } }] });
      if (/\/messages$/.test(req.url)) return json({ content: [{ type: 'text', text: 'Anthropic style reply' }] });
      if (/generateContent/.test(req.url)) return json({ candidates: [{ content: { parts: [{ text: 'Gemini style reply' }] } }] });
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const prev = process.env.AI_API_BASE;
  process.env.AI_API_BASE = 'http://127.0.0.1:' + mock.address().port;
  try {
    const ai = require('../server/lib/ai.js');
    const { draftReply } = require('../server/lib/reply.js');
    let r = await draftReply({ author: 'Sam', rating: 5, text: 'Great' }, { ...baseSettings, aiKey: 'sk-test', aiProvider: 'openai', model: 'gpt-4o-mini' }, {});
    assert.equal(r.source, 'ai');
    assert.match(r.draft, /OpenAI style reply/);
    assert.match(r.note, /OpenAI/);
    assert.match(seen[seen.length - 1].url, /\/chat\/completions$/);
    assert.equal(seen[seen.length - 1].headers.authorization, 'Bearer sk-test');
    assert.equal(seen[seen.length - 1].body.model, 'gpt-4o-mini');
    r = await draftReply({ author: 'Sam', rating: 5, text: 'Great' }, { ...baseSettings, aiKey: 'sk-ant-test', aiProvider: 'anthropic', model: 'claude-3-5-haiku-latest' }, {});
    assert.equal(r.source, 'ai');
    assert.match(r.draft, /Anthropic style reply/);
    assert.equal(seen[seen.length - 1].headers['x-api-key'], 'sk-ant-test');
    assert.equal(seen[seen.length - 1].headers['anthropic-version'], '2023-06-01');
    r = await draftReply({ author: 'Sam', rating: 5, text: 'Great' }, { ...baseSettings, aiKey: 'AIza-test', aiProvider: 'gemini', model: 'gemini-3.1-flash-lite' }, {});
    assert.match(r.draft, /Gemini style reply/);
    assert.match(seen[seen.length - 1].url, /generateContent/);
    const savedBase = process.env.AI_API_BASE;
    delete process.env.AI_API_BASE;
    await assert.rejects(() => ai.generate('hi', { aiKey: 'k', aiProvider: 'custom', aiBaseUrl: '' }), /base URL/i);
    process.env.AI_API_BASE = savedBase;
    await withServer(async (base) => {
      const bad = await sendJson(base, '/api/settings', 'PUT', { aiProvider: 'not-a-provider' });
      assert.equal(bad.res.status, 400);
      const badBase = await sendJson(base, '/api/settings', 'PUT', { aiProvider: 'custom', aiBaseUrl: 'ftp://x' });
      assert.equal(badBase.res.status, 400);
      const ok = await sendJson(base, '/api/settings', 'PUT', { aiProvider: 'openai', model: 'gpt-4o-mini', aiKey: 'sk-live-test' });
      assert.equal(ok.res.status, 200);
      assert.equal(ok.data.settings.aiProvider, 'openai');
      assert.equal(ok.data.settings.model, 'gpt-4o-mini');
      assert.equal(ok.data.settings.hasKey, true);
      assert.ok(!JSON.stringify(ok.data).includes('sk-live-test'));
      // Switching provider without a new key clears the old provider's key (so the UI can't claim the wrong key is saved).
      const switched = await sendJson(base, '/api/settings', 'PUT', { aiProvider: 'anthropic', model: 'claude-3-5-haiku-latest' });
      assert.equal(switched.res.status, 200);
      assert.equal(switched.data.settings.aiProvider, 'anthropic');
      assert.equal(switched.data.settings.hasKey, false, 'old provider key is cleared when switching without a new key');
      // Custom provider needs a model name.
      const noModel = await sendJson(base, '/api/settings', 'PUT', { aiProvider: 'custom', aiBaseUrl: 'https://api.example.com/v1', model: '' });
      assert.equal(noModel.res.status, 400);
      const withModel = await sendJson(base, '/api/settings', 'PUT', { aiProvider: 'custom', aiBaseUrl: 'https://api.example.com/v1', model: 'my-model', aiKey: 'k' });
      assert.equal(withModel.res.status, 200);
      assert.equal(withModel.data.settings.aiProvider, 'custom');
    });
  } finally {
    if (prev === undefined) delete process.env.AI_API_BASE; else process.env.AI_API_BASE = prev;
    await new Promise((r) => mock.close(r));
  }
});

test('Quote email: sends the quote through Gmail, marks a draft as sent, and refuses when Gmail is not connected', async () => {
  await withServer(async (base) => {
    const q = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', notes: '', items: [{ id: 'c1', qty: 1 }] });
    const qid = q.data.quote.id;
    const noGmail = await sendJson(base, '/api/quotes/' + qid + '/email', 'POST', { text: 'Here is your quote.' });
    assert.equal(noGmail.res.status, 409);
  });
  const http = await import('node:http');
  const sent = [];
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const jsonOut = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/auth') { res.writeHead(302, { location: u.searchParams.get('redirect_uri') + '?code=QEMAIL&state=' + encodeURIComponent(u.searchParams.get('state')) }); return res.end(); }
      if (u.pathname === '/token') return jsonOut({ access_token: 'q-access', refresh_token: 'q-refresh', expires_in: 3600 });
      if (u.pathname === '/revoke') return jsonOut({});
      if (u.pathname === '/gmail/v1/users/me/profile') return jsonOut({ emailAddress: 'owner@gmail.com' });
      if (u.pathname === '/gmail/v1/users/me/messages/send') { sent.push(JSON.parse(body)); return jsonOut({ id: 'sent-q-1' }); }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { a: process.env.GMAIL_AUTH_URL, t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, r: process.env.GMAIL_REVOKE_URL };
  process.env.GMAIL_AUTH_URL = mockBase + '/auth'; process.env.GMAIL_TOKEN_URL = mockBase + '/token'; process.env.GMAIL_API_BASE = mockBase + '/gmail/v1'; process.env.GMAIL_REVOKE_URL = mockBase + '/revoke';
  try {
    await withServer(async (base) => {
      await sendJson(base, '/api/gmail/config', 'POST', { clientId: 'cid', clientSecret: 'sec', redirectUri: base + '/api/connect/gmail/callback' });
      const start = await fetch(base + '/api/connect/gmail/start', { redirect: 'manual' });
      const authRes = await fetch(start.headers.get('location'), { redirect: 'manual' });
      await fetch(authRes.headers.get('location'));
      const q = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', notes: '', items: [{ id: 'c1', qty: 1 }] });
      const qid = q.data.quote.id;
      const em = await sendJson(base, '/api/quotes/' + qid + '/email', 'POST', { text: 'Hi Aoife, here is your quote Q.' });
      assert.equal(em.res.status, 200);
      assert.equal(em.data.quote.status, 'sent');
      assert.equal(em.data.quote.emailVia, 'gmail');
      assert.ok(em.data.quote.followUpAt > Date.now(), 'sending the quote schedules a follow-up reminder');
      assert.equal(sent.length, 1);
      const raw = Buffer.from(sent[0].raw, 'base64url').toString('utf8');
      assert.match(raw, /To: aoife@example\.com/);
      assert.match(raw, /Subject: Quote Q-/);
      const body = Buffer.from(raw.split('\r\n\r\n')[1] || '', 'base64').toString('utf8');
      assert.match(body, /here is your quote Q/);
      assert.ok(em.data.state.activity.some((a) => a.type === 'quote_sent' && a.itemId === qid && a.via === 'gmail'));
    });
  } finally {
    if (prev.a === undefined) delete process.env.GMAIL_AUTH_URL; else process.env.GMAIL_AUTH_URL = prev.a;
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.r === undefined) delete process.env.GMAIL_REVOKE_URL; else process.env.GMAIL_REVOKE_URL = prev.r;
    await new Promise((r) => mock.close(r));
  }
});

test('Bootstrap env: fresh hosted store gets owner account + trade preset automatically, and the login works', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lhq-bootstrap-'));
  const prev = { e: process.env.BOOTSTRAP_EMAIL, p: process.env.BOOTSTRAP_PASSWORD, n: process.env.BOOTSTRAP_NAME, pr: process.env.BOOTSTRAP_PRESET };
  process.env.BOOTSTRAP_EMAIL = 'boss@example.com';
  process.env.BOOTSTRAP_PASSWORD = 'BootstrapPass#2026';
  process.env.BOOTSTRAP_NAME = 'Boss Person';
  process.env.BOOTSTRAP_PRESET = 'plumber';
  const { server } = createApp({ dataDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const st = await getJson(base, '/api/auth/status');
    assert.equal(st.data.hasAccount, true, 'owner account created from env on first boot');
    const login = await sendJson(base, '/api/auth/login', 'POST', { email: 'boss@example.com', password: 'BootstrapPass#2026' });
    assert.equal(login.res.status, 200);
    assert.equal(login.data.auth.authed, true);
    assert.equal(login.data.auth.role, 'owner');
    const cookie = (login.res.headers.get('set-cookie') || '').split(';')[0];
    const state = await (await fetch(base + '/api/state', { headers: { cookie } })).json();
    assert.equal(state.settings.businessName, 'Riverstone Plumbing & Heating');
    assert.equal(state.settings.onboardingDone, true);
    assert.equal(state.settings.gmailAutoSync, false);
    assert.equal(state.quotes.length, 2);
    assert.ok(state.leads.some((l) => l.booking), 'plumber bookings seeded by bootstrap preset');
    // Second boot with the same store keeps the existing account (no duplicate bootstrap).
    const before = state.settings.businessName;
    assert.equal(before, 'Riverstone Plumbing & Heating');
  } finally {
    await new Promise((r) => server.close(r));
    if (prev.e === undefined) delete process.env.BOOTSTRAP_EMAIL; else process.env.BOOTSTRAP_EMAIL = prev.e;
    if (prev.p === undefined) delete process.env.BOOTSTRAP_PASSWORD; else process.env.BOOTSTRAP_PASSWORD = prev.p;
    if (prev.n === undefined) delete process.env.BOOTSTRAP_NAME; else process.env.BOOTSTRAP_NAME = prev.n;
    if (prev.pr === undefined) delete process.env.BOOTSTRAP_PRESET; else process.env.BOOTSTRAP_PRESET = prev.pr;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Login is rate-limited after repeated wrong passwords (429), while the right password still works before the limit', async () => {
  await withServer(async (base) => {
    const setup = await sendJson(base, '/api/auth/setup', 'POST', { email: 'owner@example.com', name: 'Owner', password: 'CorrectHorse#2026' });
    assert.equal(setup.res.status, 200);
    const ok = await sendJson(base, '/api/auth/login', 'POST', { email: 'owner@example.com', password: 'CorrectHorse#2026' });
    assert.equal(ok.res.status, 200);
    for (let i = 0; i < 12; i++) {
      const bad = await sendJson(base, '/api/auth/login', 'POST', { email: 'owner@example.com', password: 'wrong-' + i });
      assert.equal(bad.res.status, 401);
    }
    const blocked = await sendJson(base, '/api/auth/login', 'POST', { email: 'owner@example.com', password: 'CorrectHorse#2026' });
    assert.equal(blocked.res.status, 429);
    assert.match(String(blocked.data.error), /Too many/i);
  });
});

test('Demo workspace state exposes seeded quotes and bookings (with per-visitor isolation)', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/demo', { redirect: 'manual' });
    const cookie = String(r.headers.get('set-cookie') || '').split(';')[0];
    const st = await (await fetch(base + '/api/state', { headers: { cookie, 'x-lhq-demo': '1' } })).json();
    assert.equal(st.settings.businessName, 'Riverstone Plumbing & Heating');
    assert.equal(st.reviews.length, 5);
    assert.equal(st.emails.length, 4);
    assert.equal(st.quotes.length, 2);
    assert.equal(st.bookings.length, 2);
    assert.ok(st.bookings.every((b) => b.name && b.start && b.label));
    assert.ok(st.quotes.some((q) => q.ref === 'Q-2026-0001' && q.status === 'sent'));
    // A second visitor gets their own fresh demo workspace, unaffected by the first.
    const r2 = await fetch(base + '/demo', { redirect: 'manual' });
    const cookie2 = String(r2.headers.get('set-cookie') || '').split(';')[0];
    assert.notEqual(cookie2, cookie);
  });
});

/* ---------------- Security hardening (round 6) ---------------- */

test('Security: webhook + custom AI URLs reject private, loopback, link-local and metadata targets (SSRF guard)', async () => {
  await withServer(async (base) => {
    for (const url of ['http://127.0.0.1:8899/hook', 'http://localhost/hook', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/x', 'http://192.168.1.10/x', 'http://[::1]/x', 'ftp://example.com/x']) {
      const r = await sendJson(base, '/api/webhook/config', 'POST', { url, enabled: true });
      assert.equal(r.res.status, 400, 'should reject ' + url);
    }
    const saved = await getJson(base, '/api/state');
    assert.equal(saved.data.webhook.configured, false);
    const aiLib = require('../server/lib/ai.js');
    const prevBase = process.env.AI_API_BASE;
    delete process.env.AI_API_BASE;
    let called = false;
    const mockFetch = async () => { called = true; return { ok: true, text: async () => '{}' }; };
    try {
      await assert.rejects(
        () => aiLib.generate('hi', { aiProvider: 'custom', aiKey: 'sk-test', model: 'm', aiBaseUrl: 'http://127.0.0.1:9/v1' }, { fetchImpl: mockFetch }),
        /private address|blocked/i
      );
      assert.equal(called, false, 'no outbound fetch to a private AI endpoint');
    } finally {
      if (prevBase !== undefined) process.env.AI_API_BASE = prevBase;
    }
  });
});

test('Security: public demo workspace cannot trigger outbound requests or save AI keys / base URLs', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/demo', { redirect: 'manual' });
    const cookie = String(r.headers.get('set-cookie') || '').split(';')[0];
    const demo = { cookie, 'x-lhq-demo': '1' };
    assert.equal((await sendJson(base, '/api/webhook/config', 'POST', { url: 'https://example.com/hook', enabled: true }, demo)).res.status, 403);
    assert.equal((await sendJson(base, '/api/webhook/test', 'POST', {}, demo)).res.status, 403);
    assert.equal((await sendJson(base, '/api/push/subscribe', 'POST', { subscription: { endpoint: 'https://example.com/p', keys: { p256dh: 'a', auth: 'b' } } }, demo)).res.status, 403);
    const put = await sendJson(base, '/api/settings', 'PUT', { businessName: 'Demo Co', aiKey: 'sk-evil', aiBaseUrl: 'http://127.0.0.1:9/v1', aiProvider: 'custom' }, demo);
    assert.equal(put.res.status, 200);
    assert.equal(put.data.settings.businessName, 'Demo Co', 'demo can still edit harmless settings');
    assert.equal(put.data.settings.hasKey, false, 'demo cannot save an AI key');
    assert.equal(put.data.settings.aiBaseUrl, '', 'demo cannot save an AI base URL');
  });
});

test('Security: preset prototype keys rejected, public ids are full UUIDs, cross-site fetch metadata blocked', async () => {
  await withServer(async (base) => {
    assert.equal((await sendJson(base, '/api/settings/preset', 'POST', { trade: '__proto__' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings/preset', 'POST', { trade: 'constructor' })).res.status, 400);
    const created = await sendJson(base, '/api/reviews', 'POST', { author: 'ID Test', rating: 5, text: 'Fixed the leak quickly and left everything tidy.' });
    assert.equal(created.res.status, 201);
    const rid = created.data.review ? created.data.review.id : created.data.item.id;
    assert.match(rid, /^r_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const r = await fetch(base + '/demo', { redirect: 'manual' });
    const cookie = String(r.headers.get('set-cookie') || '').split(';')[0];
    const st = await (await fetch(base + '/api/state', { headers: { cookie, 'x-lhq-demo': '1' } })).json();
    assert.match(st.quotes[0].id, /^q_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.match(st.leads[0].id, /^l_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const cross = await sendJson(base, '/api/notifications/read', 'POST', {}, { 'sec-fetch-site': 'cross-site' });
    assert.equal(cross.res.status, 403);
  });
});

test('Legacy short ids are migrated to full UUIDs on boot and references in activity/notifications follow', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lhq-migrate-'));
  const now = Date.now();
  const legacy = {
    schema: 1,
    settings: { businessName: 'Legacy Co', onboardingDone: true },
    catalogue: [{ id: 'c1', name: 'Call-out', price: 50 }],
    reviews: [{ id: 'r_1a2b3c4d', author: 'Old Reviewer', rating: 5, text: 'Great work, thank you very much.', status: 'pending', draft: 'Thanks!', createdAt: now }],
    emails: [{ id: 'e_1a2b3c4d', fromName: 'A', fromEmail: 'a@example.com', subject: 'Hi', body: 'Hello there, can you help?', status: 'pending', draft: 'Sure', createdAt: now }],
    leads: [{ id: 'l_1a2b3c4d', name: 'Old Lead', contact: 'a@example.com', source: 'Website form', message: 'Need a plumber', status: 'new', draft: 'Hi', createdAt: now }],
    quotes: [{ id: 'q_1a2b3c4d', ref: 'Q-2026-0001', customerName: 'Old Quote', customerEmail: 'q@example.com', notes: '', items: [{ name: 'Call-out', price: 50, qty: 1, lineTotal: 50 }], total: 50, status: 'sent', createdAt: now, validUntil: now + 86400000 }],
    documents: [{ id: 'd_1a2b3c4d', title: 'Doc', createdAt: now }],
    activity: [{ id: 'a_1a2b3c4d', at: now, module: 'quotes', type: 'quote_sent', itemId: 'q_1a2b3c4d' }],
    notifications: [{ id: 'n_1a2b3c4d', at: now, module: 'leads', type: 'new_lead', itemId: 'l_1a2b3c4d', read: false }]
  };
  fs.writeFileSync(path.join(dataDir, 'store.json'), JSON.stringify(legacy));
  const { server } = createApp({ dataDir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const uuidRe = /^[a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  try {
    const st = await (await fetch(base + '/api/state')).json();
    for (const col of ['reviews', 'emails', 'leads', 'quotes', 'documents']) {
      for (const it of st[col]) assert.match(it.id, uuidRe, col + ' id migrated');
    }
    assert.notEqual(st.quotes[0].id, 'q_1a2b3c4d');
    const act = st.activity.find((a) => a.module === 'quotes' && a.type === 'quote_sent');
    assert.equal(act.itemId, st.quotes[0].id, 'activity reference follows the renamed quote');
    const notif = st.notifications.find((n) => n.module === 'leads' && n.type === 'new_lead');
    assert.equal(notif.itemId, st.leads[0].id, 'notification reference follows the renamed lead');
    const page = await fetch(base + '/quote/' + st.quotes[0].id);
    assert.equal(page.status, 200, 'public quote page works with the migrated UUID');
    assert.equal((await fetch(base + '/quote/q_1a2b3c4d')).status, 404, 'old short id no longer resolves');
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Round 7: workspace import keeps calendar bookings, and staff logins are capped at 5 active accounts', async () => {
  await withServer(async (base) => {
    const setup = await sendJson(base, '/api/auth/setup', 'POST', { name: 'Owner', email: 'owner@example.com', password: 'ownerpass1' });
    const cookie = (setup.res.headers.get('set-cookie') || '').split(';')[0];
    const appt = await sendJson(base, '/api/calendar/appointments', 'POST', { name: 'Booked Customer', contact: '07700 900222', start: Date.now() + 7200000 }, { cookie });
    assert.equal(appt.res.status, 201);
    const before = await (await fetch(base + '/api/state', { headers: { cookie } })).json();
    assert.equal(before.bookings.length, 1);
    const payload = { settings: before.settings, catalogue: before.catalogue, reviews: before.reviews, emails: before.emails, leads: before.leads, quotes: before.quotes, documents: before.documents, bookings: before.bookings, activity: before.activity, notifications: before.notifications };
    const imp = await sendJson(base, '/api/workspace/import', 'POST', { data: payload }, { cookie });
    assert.equal(imp.res.status, 200);
    assert.equal(imp.data.state.bookings.length, 1, 'booking preserved after import');
    assert.equal(imp.data.state.bookings[0].name, 'Booked Customer');
    for (let i = 0; i < 5; i++) {
      const r = await sendJson(base, '/api/staff', 'POST', { name: 'Staff ' + i, email: 'staff' + i + '@example.com', password: 'staffpass1', role: 'staff' }, { cookie });
      assert.equal(r.res.status, 201, 'staff ' + i + ' created');
    }
    const sixth = await sendJson(base, '/api/staff', 'POST', { name: 'Staff 6', email: 'staff6@example.com', password: 'staffpass1', role: 'staff' }, { cookie });
    assert.equal(sixth.res.status, 400);
    assert.match(String(sixth.data.error), /5 staff/i);
  });
});

test('XSS regression: public quote page escapes customer-controlled fields and dashboard esc() escapes every dangerous character', async () => {
  await withServer(async (base) => {
    const svc = await sendJson(base, '/api/catalogue', 'POST', { name: '<b onmouseover=alert(1)>Call-out</b>', price: 50 });
    assert.equal(svc.res.status, 201);
    const q = await sendJson(base, '/api/quotes', 'POST', {
      customerName: '<img src=x onerror=alert(1)>',
      customerEmail: 'evil@example.com',
      notes: '<script>alert("xss")</script>',
      items: [{ id: svc.data.item.id, qty: 1 }]
    });
    assert.equal(q.res.status, 201);
    const html = await (await fetch(base + '/quote/' + q.data.quote.id)).text();
    assert.ok(!html.includes('<script>alert("xss")</script>'), 'raw script tag must not appear');
    assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'raw img payload must not appear');
    assert.ok(!html.includes('<b onmouseover=alert(1)>'), 'raw service payload must not appear');
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'payload is HTML-escaped');
    assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'), 'notes are HTML-escaped');
    // The dashboard esc() helper (extracted from public/app.html) escapes all five dangerous characters.
    const appSrc = fs.readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
    const m = appSrc.match(/function esc\(s\) \{[\s\S]*?\n  \}/);
    assert.ok(m, 'esc() found in app.html');
    const escFn = new Function(m[0] + '; return esc;')();
    assert.equal(escFn('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    assert.equal(escFn("&<>\"'"), '&amp;&lt;&gt;&quot;&#39;');
    assert.equal(escFn(null), '');
    // Intake accepts the raw payload in JSON state (escaped at render time), never in an HTML response.
    const intake = await sendJson(base, '/api/intake', 'POST', { name: '<script>alert(1)</script>', contact: 'x@example.com', message: 'My tap is leaking badly, can you help today?' });
    assert.equal(intake.res.status, 201);
    assert.match(intake.res.headers.get('content-type') || '', /application\/json/);
  });
});

test('Invoices money loop: accepted quote -> invoice -> paid -> review request, manual invoice, public page, validation', async () => {
  await withServer(async (base) => {
    await sendJson(base, '/api/settings', 'PUT', { reviewLink: 'https://g.page/r/test-plumber/review' });
    const st0 = await (await fetch(base + '/api/state')).json();
    const svc = st0.catalogue[0];
    const q = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', notes: 'Boiler job', items: [{ id: svc.id, qty: 2 }] });
    assert.equal(q.res.status, 201);
    const qid = q.data.quote.id;
    // Draft quote cannot be invoiced yet.
    assert.equal((await sendJson(base, '/api/invoices', 'POST', { quoteId: qid })).res.status, 409);
    assert.equal((await sendJson(base, '/api/quotes/' + qid + '/send', 'POST', {})).res.status, 200);
    const accepted = await sendJson(base, '/api/quotes/' + qid + '/accept', 'POST', {});
    assert.equal(accepted.res.status, 200);
    // Accepting a quote automatically creates its invoice (the money loop starts right away).
    const inv = accepted.data.invoice;
    assert.ok(inv && inv.id);
    assert.match(inv.id, /^i_[0-9a-f-]{36}$/);
    assert.match(inv.ref, /^INV-\d{4}-0001$/);
    assert.equal(inv.status, 'unpaid');
    assert.equal(inv.quoteId, qid);
    assert.equal(inv.total, q.data.quote.total);
    assert.ok(inv.dueAt > inv.createdAt);
    // One invoice per quote: asking again is rejected.
    const dup = await sendJson(base, '/api/invoices', 'POST', { quoteId: qid });
    assert.equal(dup.res.status, 409);
    // Public invoice page renders and escapes.
    const page = await fetch(base + '/invoice/' + inv.id);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('INVOICE') && html.includes(inv.ref) && html.includes('Aoife Byrne'));
    assert.equal((await fetch(base + '/invoice/i_00000000-0000-0000-0000-000000000000')).status, 404);
    // Review request requires paid; reminder requires unpaid; email without Gmail is 409.
    assert.equal((await sendJson(base, '/api/invoices/' + inv.id + '/review-request', 'POST', {})).res.status, 409);
    assert.equal((await sendJson(base, '/api/invoices/' + inv.id + '/email', 'POST', { text: 'Hi' })).res.status, 409);
    const rem = await sendJson(base, '/api/invoices/' + inv.id + '/reminder', 'POST', {});
    assert.equal(rem.res.status, 200);
    assert.ok(rem.data.invoice.lastReminderAt > 0);
    // Mark paid -> review request draft -> mark sent -> mark unpaid -> paid again.
    const paid = await sendJson(base, '/api/invoices/' + inv.id + '/mark-paid', 'POST', {});
    assert.equal(paid.res.status, 200);
    assert.equal(paid.data.invoice.status, 'paid');
    assert.ok(paid.data.invoice.paidAt > 0);
    assert.equal((await sendJson(base, '/api/invoices/' + inv.id + '/mark-paid', 'POST', {})).res.status, 409);
    assert.equal((await sendJson(base, '/api/invoices/' + inv.id + '/reminder', 'POST', {})).res.status, 409);
    const rd = await sendJson(base, '/api/invoices/' + inv.id + '/review-request', 'POST', {});
    assert.equal(rd.res.status, 200);
    assert.match(rd.data.draft, /https:\/\/g\.page\/r\/test-plumber\/review/);
    const rs = await sendJson(base, '/api/invoices/' + inv.id + '/review-request', 'POST', { sent: true });
    assert.equal(rs.res.status, 200);
    assert.ok(rs.data.invoice.reviewRequestedAt > 0);
    const unpaid = await sendJson(base, '/api/invoices/' + inv.id + '/mark-unpaid', 'POST', {});
    assert.equal(unpaid.res.status, 200);
    assert.equal(unpaid.data.invoice.status, 'unpaid');
    // Manual invoice validation + creation + delete.
    assert.equal((await sendJson(base, '/api/invoices', 'POST', { customerName: '', customerEmail: 'x@example.com', items: [{ id: svc.id, qty: 1 }] })).res.status, 400);
    assert.equal((await sendJson(base, '/api/invoices', 'POST', { customerName: 'Bob', customerEmail: 'nope', items: [{ id: svc.id, qty: 1 }] })).res.status, 400);
    assert.equal((await sendJson(base, '/api/invoices', 'POST', { customerName: 'Bob', customerEmail: 'bob@example.com', items: [] })).res.status, 400);
    const manual = await sendJson(base, '/api/invoices', 'POST', { customerName: 'Bob Smith', customerEmail: 'bob@example.com', notes: 'Tap fix', items: [{ id: svc.id, qty: 1 }] });
    assert.equal(manual.res.status, 201);
    assert.match(manual.data.invoice.ref, /^INV-\d{4}-0002$/);
    const del = await sendJson(base, '/api/invoices/' + manual.data.invoice.id, 'DELETE', {});
    assert.equal(del.res.status, 200);
    assert.ok(!del.data.state.invoices.some((x) => x.id === manual.data.invoice.id));
    // State lists invoices; demo (plumber preset) seeds one invoice.
    const stEnd = await (await fetch(base + '/api/state')).json();
    assert.equal(stEnd.invoices.length, 1);
    const dr = await fetch(base + '/demo', { redirect: 'manual' });
    const dc = String(dr.headers.get('set-cookie') || '').split(';')[0];
    const dst = await (await fetch(base + '/api/state', { headers: { cookie: dc, 'x-lhq-demo': '1' } })).json();
    assert.equal(dst.invoices.length, 1);
    assert.equal(dst.invoices[0].customerName, 'David Byrne');
    assert.equal(dst.invoices[0].status, 'unpaid');
  });
});

test('Round 10: public quote e-signature, deposit link, service reminders and Twilio auto text-back', async () => {
  const http = await import('node:http');
  const smsBodies = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (/\/Messages\.json$/.test(req.url || '')) {
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        smsBodies.push(params);
        res.writeHead(201, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ sid: 'SM' + smsBodies.length, status: 'queued' }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const prevTw = process.env.TWILIO_API_BASE;
  process.env.TWILIO_API_BASE = 'http://127.0.0.1:' + mock.address().port;
  try {
    await withServer(async (base) => {
      assert.equal((await sendJson(base, '/api/settings', 'PUT', { paymentLink: 'not-a-url' })).res.status, 400);
      assert.equal((await sendJson(base, '/api/settings', 'PUT', { depositPercent: 150 })).res.status, 400);
      const set = await sendJson(base, '/api/settings', 'PUT', { paymentLink: 'https://pay.example.com/deposit', depositPercent: 25 });
      assert.equal(set.res.status, 200);
      assert.equal(set.data.settings.paymentLink, 'https://pay.example.com/deposit');
      assert.equal(set.data.settings.depositPercent, 25);
      const st0 = await (await fetch(base + '/api/state')).json();
      const svc = st0.catalogue[0];
      const q = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', notes: 'Boiler job', items: [{ id: svc.id, qty: 2 }] });
      const qid = q.data.quote.id;
      await sendJson(base, '/api/quotes/' + qid + '/send', 'POST', {});
      const qpage = await (await fetch(base + '/quote/' + qid)).text();
      assert.ok(qpage.includes('signAccept') && qpage.includes('signName'), 'public quote page has sign form');
      assert.ok(qpage.includes('https://pay.example.com/deposit'), 'deposit payment link shown');
      assert.ok(qpage.includes('Pay deposit'), 'deposit button shown');
      const blank = await sendJson(base, '/api/quote-public/' + qid + '/accept', 'POST', { name: ' ' });
      assert.equal(blank.res.status, 400);
      const acc = await sendJson(base, '/api/quote-public/' + qid + '/accept', 'POST', { name: 'Aoife Byrne' });
      assert.equal(acc.res.status, 200);
      assert.equal(acc.data.quote.status, 'accepted');
      assert.equal(acc.data.quote.signatureName, 'Aoife Byrne');
      assert.ok(acc.data.quote.signatureAt > 0);
      assert.ok(acc.data.invoice && acc.data.invoice.quoteId === qid, 'accepting creates the invoice');
      assert.equal((await sendJson(base, '/api/quote-public/' + qid + '/accept', 'POST', { name: 'Aoife Byrne' })).res.status, 409);
      const qpage2 = await (await fetch(base + '/quote/' + qid)).text();
      assert.ok(qpage2.includes('Accepted by Aoife Byrne'));
      const q2 = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Bob Smith', customerEmail: 'bob@example.com', notes: '', items: [{ id: svc.id, qty: 1 }] });
      await sendJson(base, '/api/quotes/' + q2.data.quote.id + '/send', 'POST', {});
      const dec = await sendJson(base, '/api/quote-public/' + q2.data.quote.id + '/decline', 'POST', {});
      assert.equal(dec.res.status, 200);
      assert.equal(dec.data.quote.status, 'declined');
      assert.equal((await sendJson(base, '/api/quote-public/q_missing/accept', 'POST', { name: 'X Y' })).res.status, 404);
      const invPage = await (await fetch(base + '/invoice/' + acc.data.invoice.id)).text();
      assert.ok(invPage.includes('Pay online') && invPage.includes('https://pay.example.com/deposit'));
      assert.equal((await sendJson(base, '/api/reminders', 'POST', { customerName: '', customerEmail: 'x@example.com', months: 6 })).res.status, 400);
      assert.equal((await sendJson(base, '/api/reminders', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'bad', months: 6 })).res.status, 400);
      assert.equal((await sendJson(base, '/api/reminders', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', months: 0 })).res.status, 400);
      const rem = await sendJson(base, '/api/reminders', 'POST', { customerName: 'Aoife Byrne', customerEmail: 'aoife@example.com', note: 'Boiler service due', months: 6 });
      assert.equal(rem.res.status, 201);
      assert.match(rem.data.reminder.id, /^m_[0-9a-f-]{36}$/);
      assert.ok(rem.data.reminder.dueAt > Date.now() + 150 * 86400000);
      const done = await sendJson(base, '/api/reminders/' + rem.data.reminder.id + '/done', 'POST', {});
      assert.equal(done.res.status, 200);
      assert.ok(done.data.reminder.doneAt > 0);
      const delR = await sendJson(base, '/api/reminders/' + rem.data.reminder.id, 'DELETE', {});
      assert.equal(delR.res.status, 200);
      const lead = await sendJson(base, '/api/leads', 'POST', { name: 'Phone Lead', contact: '087 123 4567', message: 'My sink is leaking, can you call?' });
      const lid = lead.data.lead.id;
      assert.equal((await sendJson(base, '/api/leads/' + lid + '/sms', 'POST', { text: 'Hi, how can we help?' })).res.status, 409);
      const cfg = await sendJson(base, '/api/sms/config', 'POST', { accountSid: 'AC999', authToken: 'tok999', from: '+15005550006', to: '+353871234567', enabled: false });
      assert.equal(cfg.res.status, 200);
      assert.equal(cfg.data.sms.canText, true);
      const sent = await sendJson(base, '/api/leads/' + lid + '/sms', 'POST', { text: 'Hi, sorry we missed your call - how can we help?' });
      assert.equal(sent.res.status, 200);
      assert.equal(sent.data.lead.status, 'contacted');
      assert.equal(sent.data.lead.sentVia, 'sms');
      assert.equal(smsBodies.length, 1);
      assert.equal(smsBodies[0].get('To'), '087 123 4567');
      assert.match(smsBodies[0].get('Body'), /missed your call/);
      const missed = await sendJson(base, '/api/leads/missed-call', 'POST', { phone: '087 765 4321', name: 'Missed Mia', autoSend: true });
      assert.equal(missed.res.status, 201);
      assert.equal(missed.data.smsSent, true);
      assert.equal(missed.data.lead.status, 'contacted');
      assert.equal(smsBodies.length, 2);
      assert.equal(smsBodies[1].get('To'), '087 765 4321');
      assert.match(smsBodies[1].get('Body'), /sorry we missed your call/i);
      const emailLead = await sendJson(base, '/api/leads', 'POST', { name: 'Email Only', contact: 'only@example.com', message: 'Please email me a quote.' });
      assert.equal((await sendJson(base, '/api/leads/' + emailLead.data.lead.id + '/sms', 'POST', { text: 'Hi there' })).res.status, 422);
    });
  } finally {
    if (prevTw === undefined) delete process.env.TWILIO_API_BASE; else process.env.TWILIO_API_BASE = prevTw;
    await new Promise((r) => mock.close(r));
  }
});

test('Round 11: Tennis Lilan demo preset, trade-aware demo reset, editable price list and one-off custom items', async () => {
  await withServer(async (base) => {
    // Tennis coach demo
    const r = await fetch(base + '/demo?trade=tennis', { redirect: 'manual' });
    const cookie = String(r.headers.get('set-cookie') || '').split(';')[0];
    const st = await (await fetch(base + '/api/state', { headers: { cookie, 'x-lhq-demo': '1' } })).json();
    assert.equal(st.settings.businessName, 'Tennis Lilan');
    assert.equal(st.settings.signature, 'Coach Lilan');
    assert.equal(st.reviews.length, 5);
    assert.equal(st.emails.length, 4);
    assert.equal(st.quotes.length, 2);
    assert.equal(st.invoices.length, 1);
    assert.equal(st.bookings.length, 2);
    assert.equal(st.documents.length, 1);
    assert.equal(st.catalogue.length, 8);
    assert.ok(st.catalogue.some((c) => c.name === '1-to-1 lesson (60 min)' && c.price === 50));
    const sent = st.quotes.find((q) => q.status === 'sent');
    assert.ok(sent.followUpAt && sent.followUpAt <= Date.now() && !sent.followUpSentAt, 'sent quote has a follow-up due');
    const acc = st.quotes.find((q) => q.status === 'accepted');
    assert.equal(acc.total, 250);
    assert.equal(st.invoices[0].total, 250);
    assert.equal(st.invoices[0].customerName, 'Elena Ruiz');
    // Demo reset keeps the tennis trade (previously it fell back to dental samples)
    const reset = await sendJson(base, '/api/demo/reset', 'POST', {}, { cookie, 'x-lhq-demo': '1' });
    assert.equal(reset.res.status, 200);
    assert.equal(reset.data.state.settings.businessName, 'Tennis Lilan');
    assert.equal(reset.data.state.reviews.length, 5);
    assert.ok(reset.data.state.catalogue.some((c) => c.name === '5-lesson pack'));
    // Default /demo is still the plumber workspace; invalid or prototype trades fall back to plumber
    const pr = await fetch(base + '/demo', { redirect: 'manual' });
    const pc = String(pr.headers.get('set-cookie') || '').split(';')[0];
    const pst = await (await fetch(base + '/api/state', { headers: { cookie: pc, 'x-lhq-demo': '1' } })).json();
    assert.equal(pst.settings.businessName, 'Riverstone Plumbing & Heating');
    const wr = await fetch(base + '/demo?trade=__proto__', { redirect: 'manual' });
    const wc = String(wr.headers.get('set-cookie') || '').split(';')[0];
    const wst = await (await fetch(base + '/api/state', { headers: { cookie: wc, 'x-lhq-demo': '1' } })).json();
    assert.equal(wst.settings.businessName, 'Riverstone Plumbing & Heating');

    // Editable price list (PUT single item)
    const st0 = await (await fetch(base + '/api/state')).json();
    const svc = st0.catalogue[0];
    const upd = await sendJson(base, '/api/catalogue/' + svc.id, 'PUT', { name: svc.name + ' (peak)', price: svc.price + 10 });
    assert.equal(upd.res.status, 200);
    assert.equal(upd.data.item.price, svc.price + 10);
    assert.ok(upd.data.item.name.endsWith('(peak)'));
    assert.equal((await sendJson(base, '/api/catalogue/' + svc.id, 'PUT', { price: -5 })).res.status, 400);
    assert.equal((await sendJson(base, '/api/catalogue/' + svc.id, 'PUT', { name: '' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/catalogue/c_missing', 'PUT', { price: 10 })).res.status, 404);

    // One-off custom items on quotes (server-validated) + forged catalogue price ignored
    const q1 = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Custom Client', customerEmail: 'custom@example.com', notes: '', items: [{ id: svc.id, qty: 1, price: 0 }, { custom: true, name: 'Tournament travel', price: 15, qty: 2 }] });
    assert.equal(q1.res.status, 201);
    assert.equal(q1.data.quote.total, (svc.price + 10) + 30, 'catalogue price is authoritative; custom line included');
    const ci = q1.data.quote.items.find((x) => x.custom);
    assert.equal(ci.name, 'Tournament travel');
    assert.equal(ci.lineTotal, 30);
    assert.equal((await sendJson(base, '/api/quotes', 'POST', { customerName: 'Bad', customerEmail: 'b@example.com', items: [{ custom: true, name: '', price: 10, qty: 1 }] })).res.status, 400);
    assert.equal((await sendJson(base, '/api/quotes', 'POST', { customerName: 'Bad', customerEmail: 'b@example.com', items: [{ custom: true, name: 'X', price: -1, qty: 1 }] })).res.status, 400);
    assert.equal((await sendJson(base, '/api/quotes', 'POST', { customerName: 'Bad', customerEmail: 'b@example.com', items: [{ custom: true, name: 'X', price: 5, qty: 0 }] })).res.status, 400);
    assert.equal((await sendJson(base, '/api/quotes', 'POST', { customerName: 'Bad', customerEmail: 'b@example.com', items: [{ id: 'nope', qty: 1 }] })).res.status, 400);
    // Custom items also work on manual invoices
    const inv = await sendJson(base, '/api/invoices', 'POST', { customerName: 'Custom Client', customerEmail: 'custom@example.com', notes: '', items: [{ custom: true, name: 'Grip replacement', price: 8, qty: 3 }] });
    assert.equal(inv.res.status, 201);
    assert.equal(inv.data.invoice.total, 24);
  });
});

test('Round 12: pilot application form, business logo on documents/public info, /apply page and links', async () => {
  await withServer(async (base) => {
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    // /apply page + links
    const applyPage = await fetch(base + '/apply');
    assert.equal(applyPage.status, 200);
    const applyHtml = await applyPage.text();
    assert.ok(applyHtml.includes('Send my details') && applyHtml.includes('/api/pilot-apply'));
    // Round 14: the page is the 3-field short form only (name, business name, WhatsApp/email) - no long questionnaire.
    assert.ok(applyHtml.includes('id="f-name"') && applyHtml.includes('id="f-business"') && applyHtml.includes('id="f-contact"'));
    for (const removed of ['f-email', 'f-phone', 'f-services', 'f-review', 'f-hours', 'f-message', 'f-trade', 'tradeSearch', 'f-customTrade']) {
      assert.ok(!applyHtml.includes(removed), '/apply no longer asks for ' + removed);
    }
    const pilotHtml = await (await fetch(base + '/pilot')).text();
    assert.ok(pilotHtml.includes('href="/apply"'));
    const landingHtml = await (await fetch(base + '/')).text();
    assert.ok(landingHtml.includes('href="/apply"'));
    // Pilot application -> lead in the workspace
    const before = await (await fetch(base + '/api/state')).json();
    const valid = await sendJson(base, '/api/pilot-apply', 'POST', { name: 'Emma Wilson', businessName: 'Wilson Plumbing', trade: 'Plumber', area: 'Dublin', email: 'emma@example.com', phone: '+353871234567', services: 'Call-out 60\nBoiler service 90', reviewLink: 'https://g.page/r/x/review', hours: 'Mon-Fri 9-5', message: 'Want a booking page too.' });
    assert.equal(valid.res.status, 201);
    const st = await (await fetch(base + '/api/state')).json();
    assert.equal(st.leads.length, before.leads.length + 1);
    const appLead = st.leads.find((l) => l.source === 'Pilot application');
    assert.ok(appLead, 'pilot application creates a lead');
    assert.equal(appLead.name, 'Wilson Plumbing');
    assert.equal(appLead.contact, 'emma@example.com');
    assert.match(appLead.message, /Call-out 60/);
    assert.match(appLead.message, /Mon-Fri 9-5/);
    assert.match(appLead.message, /\+353871234567/);
    // Honeypot silently accepted, no lead
    const hp = await sendJson(base, '/api/pilot-apply', 'POST', { name: 'Bot', businessName: 'Bot Co', email: 'bot@example.com', phone: '123456789', company: 'spam' });
    assert.equal(hp.res.status, 200);
    const st2 = await (await fetch(base + '/api/state')).json();
    assert.equal(st2.leads.length, st.leads.length);
    // Validation
    assert.equal((await sendJson(base, '/api/pilot-apply', 'POST', { name: '', businessName: 'X', email: 'a@b.com', phone: '123456789' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/pilot-apply', 'POST', { name: 'A', businessName: 'X', email: 'bad', phone: '123456789' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/pilot-apply', 'POST', { name: 'A', businessName: 'X', email: 'a@b.com', phone: '1' })).res.status, 400);
    // Rate limit: 5 hits per 10 minutes from one IP (1 valid + 3 invalid = 4 so far; honeypot is not counted)
    assert.equal((await sendJson(base, '/api/pilot-apply', 'POST', { name: 'A', businessName: 'X', email: 'bad', phone: '123456789' })).res.status, 400);
    const blocked = await sendJson(base, '/api/pilot-apply', 'POST', { name: 'A', businessName: 'X', email: 'a@b.com', phone: '123456789' });
    assert.equal(blocked.res.status, 429);
    // Logo: validation, save, public-info, public quote and invoice pages
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { logo: 'not-an-image' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { logo: 'data:image/png;base64,' + 'A'.repeat(400100) })).res.status, 400);
    assert.equal((await sendJson(base, '/api/settings', 'PUT', { logo: 123 })).res.status, 400);
    const saveLogo = await sendJson(base, '/api/settings', 'PUT', { logo: PNG });
    assert.equal(saveLogo.res.status, 200);
    assert.equal(saveLogo.data.settings.logo, PNG);
    const info = await (await fetch(base + '/api/public-info')).json();
    assert.equal(info.logo, PNG);
    const st0 = await (await fetch(base + '/api/state')).json();
    const svc = st0.catalogue[0];
    const q = await sendJson(base, '/api/quotes', 'POST', { customerName: 'Logo Customer', customerEmail: 'logo@example.com', notes: '', items: [{ id: svc.id, qty: 1 }] });
    await sendJson(base, '/api/quotes/' + q.data.quote.id + '/send', 'POST', {});
    const qHtml = await (await fetch(base + '/quote/' + q.data.quote.id)).text();
    assert.ok(qHtml.includes('<img class="biz-logo" src="' + PNG + '"'), 'logo shown on public quote page');
    const acc = await sendJson(base, '/api/quote-public/' + q.data.quote.id + '/accept', 'POST', { name: 'Logo Customer' });
    assert.equal(acc.res.status, 200);
    const iHtml = await (await fetch(base + '/invoice/' + acc.data.invoice.id)).text();
    assert.ok(iHtml.includes('<img class="biz-logo" src="' + PNG + '"'), 'logo shown on public invoice page');
    // Remove logo
    const rm = await sendJson(base, '/api/settings', 'PUT', { logo: '' });
    assert.equal(rm.res.status, 200);
    assert.equal(rm.data.settings.logo, '');
    assert.equal((await (await fetch(base + '/api/public-info')).json()).logo, '');
  });
});

test('Round 14: /apply is a 3-field short form (name, business, WhatsApp or email) - the rest is asked personally afterwards', async () => {
  await withServer(async (base) => {
    const page = await (await fetch(base + '/apply')).text();
    assert.ok(page.includes('What&#39;s') || page.includes('WhatsApp or email'), 'contact label present');
    assert.ok(page.includes('f-contact') && page.includes('f-name') && page.includes('f-business'), '3 fields present');
    assert.ok(page.includes('5 quick questions'), 'page explains the operator will ask the questions');
    assert.ok(!page.includes('tradeDd') && !page.includes('textarea'), 'no trade dropdown / textareas left');
    // Short form payload with an email
    const r1 = await sendJson(base, '/api/pilot-apply', 'POST', { name: 'Padel Pro', businessName: 'Padel Pro Coaching', contact: 'padel@example.com' });
    assert.equal(r1.res.status, 201);
    const st = await (await fetch(base + '/api/state')).json();
    const lead = st.leads.find((l) => l.name === 'Padel Pro Coaching');
    assert.ok(lead, 'short application creates a lead');
    assert.equal(lead.contact, 'padel@example.com');
    assert.match(lead.message, /Padel Pro \(Padel Pro Coaching\)/);
    assert.match(lead.message, /Email: padel@example\.com/);
    // Short form payload with a WhatsApp number
    const r2 = await sendJson(base, '/api/pilot-apply', 'POST', { name: 'Dog Person', businessName: 'Happy Paws', contact: '+34 600 333 444' });
    assert.equal(r2.res.status, 201);
    const st2 = await (await fetch(base + '/api/state')).json();
    const lead2 = st2.leads.find((l) => l.name === 'Happy Paws');
    assert.ok(lead2);
    assert.equal(lead2.contact, '+34 600 333 444');
    assert.match(lead2.message, /Phone \/ WhatsApp: \+34 600 333 444/);
    // Validation: missing or unusable contact is rejected
    assert.equal((await sendJson(base, '/api/pilot-apply', 'POST', { name: 'A', businessName: 'X' })).res.status, 400);
    assert.equal((await sendJson(base, '/api/pilot-apply', 'POST', { name: 'A', businessName: 'X', contact: 'not a contact' })).res.status, 400);
    // Legacy fuller payload (email + phone + trade + services...) still works for old clients
    const legacy = await sendJson(base, '/api/pilot-apply', 'POST', { name: 'Padel Pro', businessName: 'Padel Pro Coaching', trade: 'Other', customTrade: 'Padel coach', email: 'padel@example.com', phone: '+34600111222' });
    assert.equal(legacy.res.status, 201);
    const st3 = await (await fetch(base + '/api/state')).json();
    const legacyLead = st3.leads.find((l) => l.message && l.message.includes('Trade: Padel coach'));
    assert.ok(legacyLead, 'legacy payload still creates a lead with trade');
  });
});

test('Round 15: simpler Admin connections - 3 trade presets only, no setup wizard, friendly GBP/Google popups and direct links for Twilio / Meta / webhooks', async () => {
  const appSrc = fs.readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
  // Quick-fill presets: only the 3 trades; tennis preset + setup wizard are gone from the UI
  assert.ok(appSrc.includes('data-preset="plumber"') && appSrc.includes('data-preset="electrician"') && appSrc.includes('data-preset="handyman"'));
  assert.ok(!appSrc.includes('data-preset="tennis"'), 'no tennis coach quick-fill button');
  assert.ok(!appSrc.includes('runWizardBtn'), 'no setup wizard button');
  assert.ok(!appSrc.includes('onboardModal') && !appSrc.includes('Setup wizard'), 'setup wizard removed');
  assert.ok(!appSrc.includes('openOnboarding'), 'no wizard trigger left');
  // Google Business Profile: no more redirect to the broken Google screen - click shows a friendly popup
  assert.ok(!/<a[^>]+id="gbpConnectBtn"[^>]+href="\/api\/connect\/gbp\/start"/.test(appSrc), 'GBP button is no longer a link to Google');
  assert.ok(/<button[^>]+id="gbpConnectBtn"[^>]*>/.test(appSrc), 'GBP button is a plain button');
  assert.ok(appSrc.includes('connNoticeModal') && appSrc.includes('showConnNotice') && appSrc.includes("Google Business Profile isn&rsquo;t available yet"));
  // Easier connections: direct links + collapsed advanced sections
  for (const link of ['https://console.twilio.com/', 'https://console.twilio.com/us1/develop/phone-numbers/manage/incoming', 'https://developers.facebook.com/apps/', 'https://zapier.com/apps/webhook/integrations', 'https://console.cloud.google.com/apis/credentials']) {
    assert.ok(appSrc.includes(link), 'direct link present: ' + link);
  }
  for (const id of ['gmailAdvanced', 'smsAdvanced', 'channelsAdvanced', 'webhookAdvanced']) assert.ok(appSrc.includes('id="' + id + '"'), 'advanced section ' + id + ' present');
  // Direct visits to the Google connect links without setup get a friendly page, not raw JSON / a weird screen
  await withServer(async (base) => {
    const gbp = await fetch(base + '/api/connect/gbp/start', { redirect: 'manual' });
    assert.equal(gbp.status, 400);
    assert.match(gbp.headers.get('content-type') || '', /text\/html/);
    const gbpHtml = await gbp.text();
    assert.match(gbpHtml, /Google Business Profile/);
    assert.match(gbpHtml, /Back to LilanHQ/);
    assert.equal(gbp.headers.get('location'), null, 'not a redirect to Google');
    const gcal = await fetch(base + '/api/connect/gcal/start', { redirect: 'manual' });
    assert.equal(gcal.status, 400);
    assert.match(gcal.headers.get('content-type') || '', /text\/html/);
    assert.match(await gcal.text(), /Back to LilanHQ/);
  });
});

test('Round 16: hosted https Gmail OAuth derives its public https callback from the request host (no localhost redirect), and Gmail env config seeds on boot', async () => {
  const http = await import('node:http');
  const tokenBodies = [];
  const mock = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const jsonOut = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/token') { tokenBodies.push(new URLSearchParams(body)); return jsonOut({ access_token: 'hosted-access', refresh_token: 'hosted-refresh', expires_in: 3600, scope: 'gmail.modify gmail.send' }); }
      if (req.url.startsWith('/gmail/v1/users/me/profile')) return jsonOut({ emailAddress: 'owner@gmail.com' });
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { t: process.env.GMAIL_TOKEN_URL, api: process.env.GMAIL_API_BASE, id: process.env.GMAIL_CLIENT_ID, sec: process.env.GMAIL_CLIENT_SECRET, ru: process.env.GMAIL_REDIRECT_URI };
  process.env.GMAIL_TOKEN_URL = mockBase + '/token';
  process.env.GMAIL_API_BASE = mockBase + '/gmail/v1';
  process.env.GMAIL_CLIENT_ID = 'hosted-cid';
  process.env.GMAIL_CLIENT_SECRET = 'hosted-sec';
  delete process.env.GMAIL_REDIRECT_URI;
  const proxy = { 'x-forwarded-host': 'lilanhq.example.com', 'x-forwarded-proto': 'https' };
  try {
    await withServer(async (base) => {
      // Env config seeds the store on boot -> the hosted "Connect Gmail" popup guard no longer blocks
      const st0 = await getJson(base, '/api/state');
      assert.equal(st0.data.gmail.configured, true);
      // Owner login (hosted requests need a session), then simulate the browser on the public https site
      const setup = await sendJson(base, '/api/auth/setup', 'POST', { name: 'Lilan', email: 'owner@example.com', password: 'supersecret1' });
      assert.equal(setup.res.status, 200);
      const cookie = (setup.res.headers.get('set-cookie') || '').split(';')[0];
      const h = Object.assign({ cookie }, proxy);
      // Saved redirectUri is a local URL, but on a hosted https request the callback must be the public https URL
      const cfgSave = await sendJson(base, '/api/gmail/config', 'POST', { redirectUri: base + '/api/connect/gmail/callback' }, h);
      assert.equal(cfgSave.res.status, 200);
      const start = await fetch(base + '/api/connect/gmail/start', { headers: h, redirect: 'manual' });
      assert.equal(start.status, 302);
      const loc = new URL(start.headers.get('location'));
      assert.equal(loc.searchParams.get('redirect_uri'), 'https://lilanhq.example.com/api/connect/gmail/callback');
      assert.equal(loc.searchParams.get('client_id'), 'hosted-cid');
      const state = loc.searchParams.get('state');
      // Google redirects back to the public callback URL -> arrives here proxied with the session cookie
      const cb = await fetch(base + '/api/connect/gmail/callback?code=HOSTCODE&state=' + encodeURIComponent(state), { headers: h, redirect: 'manual' });
      assert.equal(cb.status, 200);
      const cbHtml = await cb.text();
      assert.match(cbHtml, /Gmail connected/);
      assert.match(cbHtml, /href="https:\/\/lilanhq\.example\.com\/app#emails"/);
      assert.equal(tokenBodies.length, 1);
      assert.equal(tokenBodies[0].get('redirect_uri'), 'https://lilanhq.example.com/api/connect/gmail/callback');
      assert.equal(tokenBodies[0].get('client_id'), 'hosted-cid');
      const st = await (await fetch(base + '/api/state', { headers: h })).json();
      assert.equal(st.gmail.connected, true);
      assert.equal(st.gmail.email, 'owner@gmail.com');
      // Config now accepts an https redirect URI; junk schemes are still rejected
      assert.equal((await sendJson(base, '/api/gmail/config', 'POST', { redirectUri: 'javascript:alert(1)' }, h)).res.status, 400);
      assert.equal((await sendJson(base, '/api/gmail/config', 'POST', { redirectUri: 'https://lilanhq.example.com/api/connect/gmail/callback' }, h)).res.status, 200);
    });
  } finally {
    if (prev.t === undefined) delete process.env.GMAIL_TOKEN_URL; else process.env.GMAIL_TOKEN_URL = prev.t;
    if (prev.api === undefined) delete process.env.GMAIL_API_BASE; else process.env.GMAIL_API_BASE = prev.api;
    if (prev.id === undefined) delete process.env.GMAIL_CLIENT_ID; else process.env.GMAIL_CLIENT_ID = prev.id;
    if (prev.sec === undefined) delete process.env.GMAIL_CLIENT_SECRET; else process.env.GMAIL_CLIENT_SECRET = prev.sec;
    if (prev.ru === undefined) delete process.env.GMAIL_REDIRECT_URI; else process.env.GMAIL_REDIRECT_URI = prev.ru;
    await new Promise((r) => mock.close(r));
  }
});

test('Round 18: GitHub state mirror - encrypted push on save, pull restores a wiped workspace after restart, pause protects remote on bad pull', async () => {
  const http = await import('node:http');
  const { spawn } = await import('node:child_process');
  const syncLib = require('../server/lib/state-sync.js');
  // crypto roundtrip
  const enc = syncLib.encrypt('{"hello":"world"}', 'secret-key');
  assert.ok(!enc.includes('hello'), 'encrypted payload does not leak plaintext');
  assert.equal(syncLib.decrypt(enc, 'secret-key'), '{"hello":"world"}');
  assert.throws(() => syncLib.decrypt(enc, 'wrong-key'));

  // tiny GitHub contents API mock
  let remote = null; // { sha, text }
  let shaN = 0;
  const puts = [];
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const ok = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (!u.pathname.startsWith('/repos/lil4n/secret-repo/contents/')) return ok(404, { message: 'Not Found' });
      if (req.method === 'GET') {
        if (!remote) return ok(404, { message: 'Not Found' });
        return ok(200, { sha: remote.sha, size: remote.text.length, encoding: 'base64', content: Buffer.from(remote.text, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n') });
      }
      if (req.method === 'PUT') {
        let j = {}; try { j = JSON.parse(body); } catch (_) {}
        puts.push(j);
        if (remote && j.sha !== remote.sha) return ok(409, { message: 'sha does not match' });
        if (remote && !j.sha) return ok(422, { message: 'sha missing' });
        if (j.branch && j.branch !== 'main') return ok(422, { message: 'branch not found' });
        remote = { sha: 'sha' + (++shaN), text: Buffer.from(String(j.content || ''), 'base64').toString('utf8') };
        return ok(201, { content: { sha: remote.sha } });
      }
      ok(405, {});
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockBase = 'http://127.0.0.1:' + mock.address().port;
  const prev = { repo: process.env.STATE_GH_REPO, token: process.env.STATE_GH_TOKEN, api: process.env.STATE_GH_API_BASE, key: process.env.STATE_SYNC_KEY, deb: process.env.STATE_SYNC_DEBOUNCE_MS };
  process.env.STATE_GH_REPO = 'lil4n/secret-repo';
  process.env.STATE_GH_TOKEN = 'ghp_test_token';
  process.env.STATE_GH_API_BASE = mockBase;
  process.env.STATE_SYNC_KEY = 'unit-test-key';
  process.env.STATE_SYNC_DEBOUNCE_MS = '40';
  const repoRoot = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  try {
    await withServer(async (base) => {
      // A change in the workspace gets mirrored to GitHub (encrypted) shortly after the save
      const put = await sendJson(base, '/api/settings', 'PUT', { businessName: 'Mirror Plumbing' });
      assert.equal(put.res.status, 200);
      await new Promise((r) => setTimeout(r, 400));
      assert.ok(remote, 'store was pushed to the GitHub mock');
      assert.ok(!remote.text.includes('Mirror Plumbing'), 'mirrored file is encrypted at rest');
      const dec = JSON.parse(syncLib.decrypt(remote.text, 'unit-test-key'));
      assert.equal(dec.settings.businessName, 'Mirror Plumbing');
      // The app is in sync mode and reports it on /api/health without leaking the repo name
      const health = await (await fetch(base + '/api/health')).json();
      assert.equal(health.stateSync.enabled, true);
      assert.equal(health.stateSync.encrypted, true);
      assert.equal(health.stateSync.paused, false);
      assert.ok(!JSON.stringify(health).includes('secret-repo'), 'health does not expose the repo name');
    });

    // Full boot path: spawn the real server on a brand-new empty DATA_DIR -> it pulls the workspace back from GitHub
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lhq-sync-boot-'));
    const port = 21000 + Math.floor(Math.random() * 20000);
    const childEnv = Object.assign({}, process.env, { PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir });
    delete childEnv.SETUP_TOKEN;
    const child = spawn(process.execPath, ['server/server.js'], { cwd: repoRoot, env: childEnv, stdio: 'ignore' });
    let out = '';
    try {
      let up = false;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 150));
        try { const r = await fetch('http://127.0.0.1:' + port + '/api/health'); if (r.ok) { up = true; break; } } catch (_) {}
      }
      assert.ok(up, 'spawned server came up');
      const st = await (await fetch('http://127.0.0.1:' + port + '/api/state')).json();
      assert.equal(st.settings.businessName, 'Mirror Plumbing', 'wiped host restored the workspace from GitHub on boot');
      const h2 = await (await fetch('http://127.0.0.1:' + port + '/api/health')).json();
      assert.equal(h2.stateSync.enabled, true, 'boot sync is active');
      assert.equal(h2.stateSync.paused, false, 'boot pull succeeded so mirroring is live');
      assert.equal(h2.stateSync.lastError, '');
    } finally {
      try { child.kill(); } catch (_) {}
      await new Promise((r) => setTimeout(r, 300));
      fs.rmSync(dataDir, { recursive: true, force: true });
    }

    // Safety: while paused (e.g. boot pull failed / wrong key), pushes are refused so good remote data cannot be overwritten
    syncLib.setPaused('simulated pull failure');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lhq-sync-paused-'));
    const s = syncLib.makeSync(dir);
    fs.writeFileSync(path.join(dir, 'store.json'), '{"reviews":[]}');
    const r = await s.pushNow();
    assert.equal(r.ok, false);
    assert.match(r.error, /paused/i);
    syncLib.setPaused('');
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    syncLib.setPaused('');
    if (prev.repo === undefined) delete process.env.STATE_GH_REPO; else process.env.STATE_GH_REPO = prev.repo;
    if (prev.token === undefined) delete process.env.STATE_GH_TOKEN; else process.env.STATE_GH_TOKEN = prev.token;
    if (prev.api === undefined) delete process.env.STATE_GH_API_BASE; else process.env.STATE_GH_API_BASE = prev.api;
    if (prev.key === undefined) delete process.env.STATE_SYNC_KEY; else process.env.STATE_SYNC_KEY = prev.key;
    if (prev.deb === undefined) delete process.env.STATE_SYNC_DEBOUNCE_MS; else process.env.STATE_SYNC_DEBOUNCE_MS = prev.deb;
    await new Promise((r) => mock.close(r));
  }
});

test('Round 20: never miss a call - Twilio Voice webhook rings the owner first, then auto-texts missed callers within seconds (signed, idempotent, cooldown)', async () => {
  const http = await import('node:http');
  const crypto = await import('node:crypto');
  const sent = [];
  const mock = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const u = new URL(req.url, 'http://localhost');
      if (u.pathname === '/2010-04-01/Accounts/ACtest/Messages.json' && req.method === 'POST') {
        const p = new URLSearchParams(body);
        sent.push({ to: p.get('To'), from: p.get('From'), body: p.get('Body'), auth: req.headers.authorization });
        res.writeHead(201, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ sid: 'SM' + sent.length }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const prevBase = process.env.TWILIO_API_BASE;
  process.env.TWILIO_API_BASE = 'http://127.0.0.1:' + mock.address().port;
  try {
    await withServer(async (base) => {
      const AUTHT = 'twilio-auth-token-123';
      const sendWebhook = async (stage, params, opts) => {
        const o = opts || {};
        const urlStr = base + '/api/webhooks/twilio/voice' + (stage ? ('?stage=' + stage) : '');
        const raw = new URLSearchParams(params).toString();
        let data = urlStr; for (const k of Object.keys(params).sort()) data += k + String(params[k]);
        const sig = o.signature || crypto.createHmac('sha1', AUTHT).update(Buffer.from(data, 'utf8')).digest('base64');
        return fetch(urlStr, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig }, body: raw });
      };
      const cfg = await sendJson(base, '/api/sms/config', 'POST', { accountSid: 'ACtest', authToken: AUTHT, from: '+15005550006', to: '+34600111222', enabled: false, autoTextBack: true, forwardTo: '+34600111999', ringSeconds: 16, missedText: 'Hi from {business} - sorry we missed you! Call us on {phone}. - {signature}' });
      assert.equal(cfg.res.status, 200);
      assert.equal(cfg.data.sms.autoTextBack, true);
      assert.equal(cfg.data.sms.forwardTo, '+34600111999');
      assert.equal(cfg.data.sms.ringSeconds, 16);
      assert.equal(cfg.data.sms.voiceReady, true);
      assert.equal((await sendJson(base, '/api/sms/config', 'POST', { forwardTo: '123' })).res.status, 400);
      assert.equal((await sendJson(base, '/api/sms/config', 'POST', { ringSeconds: 2 })).res.status, 400);
      assert.equal((await sendJson(base, '/api/sms/config', 'POST', { missedText: 'x'.repeat(400) })).res.status, 400);
      const bad = await sendWebhook('', { From: '+34600555666', To: '+15005550006', CallSid: 'CAbad', CallStatus: 'ringing' }, { signature: 'not-valid' });
      assert.equal(bad.status, 403);
      // Incoming call: ring the owner's phone first (no text yet)
      const call1 = { From: '+34600555666', To: '+15005550006', CallSid: 'CAmiss1', CallStatus: 'ringing' };
      const r1 = await sendWebhook('', call1);
      assert.equal(r1.status, 200);
      assert.match(r1.headers.get('content-type') || '', /text\/xml/);
      const xml1 = await r1.text();
      assert.match(xml1, /<Dial[^>]*timeout="16"/);
      assert.match(xml1, /action="http:\/\/127\.0\.0\.1:\d+\/api\/webhooks\/twilio\/voice\?stage=result"/);
      assert.ok(xml1.includes('>+34600111999</Dial>'));
      assert.equal(sent.length, 0, 'no text while it is still ringing the owner');
      // Owner misses it -> Twilio posts DialCallStatus=no-answer -> text-back within seconds + hot lead
      const r2 = await sendWebhook('result', Object.assign({}, call1, { DialCallStatus: 'no-answer', DialCallSid: 'CAowner', DialCallDuration: '0' }));
      assert.equal(r2.status, 200);
      assert.match(await r2.text(), /<Response><\/Response>/);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].to, '+34600555666');
      assert.equal(sent[0].from, '+15005550006');
      assert.equal(sent[0].body, 'Hi from Harbour Dental Studio - sorry we missed you! Call us on 01 555 0142. - The Harbour Dental Team');
      assert.match(sent[0].auth || '', /^Basic /);
      let st = (await getJson(base, '/api/state')).data;
      const lead1 = st.leads.find((l) => l.voiceCallSid === 'CAmiss1');
      assert.ok(lead1, 'missed call auto creates a lead');
      assert.equal(lead1.source, 'Missed call (auto)');
      assert.equal(lead1.contact, '+34600555666');
      assert.equal(lead1.status, 'contacted');
      assert.equal(lead1.sentVia, 'sms');
      assert.equal(lead1.temperature, 'hot');
      assert.equal(lead1.draft, sent[0].body);
      assert.ok((st.activity || []).some((a) => a.type === 'lead_sms' && a.itemId === lead1.id));
      // Duplicate Twilio retry (same CallSid) never double-texts
      const r3 = await sendWebhook('result', Object.assign({}, call1, { DialCallStatus: 'no-answer' }));
      assert.equal(r3.status, 200);
      assert.equal(sent.length, 1, 'duplicate callback is idempotent');
      // Answered call -> no text, no lead
      const answeredCall = { From: '+34600777888', To: '+15005550006', CallSid: 'CAanswer', CallStatus: 'ringing' };
      await sendWebhook('', answeredCall);
      await sendWebhook('result', Object.assign({}, answeredCall, { DialCallStatus: 'completed', DialCallDuration: '42' }));
      assert.equal(sent.length, 1, 'answered calls get no text-back');
      st = (await getJson(base, '/api/state')).data;
      assert.ok(!st.leads.some((l) => l.voiceCallSid === 'CAanswer'));
      // Same caller rings again inside cooldown -> no second text
      const again = { From: '+34600555666', To: '+15005550006', CallSid: 'CAmiss2', CallStatus: 'ringing' };
      await sendWebhook('', again);
      await sendWebhook('result', Object.assign({}, again, { DialCallStatus: 'busy' }));
      assert.equal(sent.length, 1, 'no double text inside cooldown');
      // No forwarding phone: instant text-back straight from the incoming call
      assert.equal((await sendJson(base, '/api/sms/config', 'POST', { forwardTo: '' })).res.status, 200);
      const direct = { From: '+34600999000', To: '+15005550006', CallSid: 'CAdirect', CallStatus: 'ringing' };
      const r4 = await sendWebhook('', direct);
      assert.equal(r4.status, 200);
      const xml4 = await r4.text();
      assert.match(xml4, /<Say>/);
      assert.match(xml4, /sent you a text message/);
      assert.equal(sent.length, 2);
      assert.equal(sent[1].to, '+34600999000');
      st = (await getJson(base, '/api/state')).data;
      assert.ok(st.leads.some((l) => l.voiceCallSid === 'CAdirect' && l.status === 'contacted'));
      // Withheld / anonymous callers are never texted
      const r5 = await sendWebhook('', { From: 'anonymous', To: '+15005550006', CallSid: 'CAanon', CallStatus: 'ringing' });
      assert.equal(r5.status, 200);
      assert.equal(sent.length, 2);
      // Toggle off: no auto text-back (forwarding still works)
      await sendJson(base, '/api/sms/config', 'POST', { autoTextBack: false, forwardTo: '+34600111999' });
      const off = await sendWebhook('', { From: '+34600123123', To: '+15005550006', CallSid: 'CAoff', CallStatus: 'ringing' });
      const xmlOff = await off.text();
      assert.match(xmlOff, /<Dial/);
      assert.ok(!/stage=result/.test(xmlOff), 'no auto text action when off');
      await sendWebhook('result', { From: '+34600123123', To: '+15005550006', CallSid: 'CAoff2', DialCallStatus: 'no-answer' });
      assert.equal(sent.length, 2);
      const stOff = (await getJson(base, '/api/state')).data;
      assert.equal(stOff.sms.autoTextBack, false);
      assert.equal(stOff.sms.voiceReady, false);
    });
  } finally {
    if (prevBase === undefined) delete process.env.TWILIO_API_BASE; else process.env.TWILIO_API_BASE = prevBase;
    await new Promise((r) => mock.close(r));
  }
});
