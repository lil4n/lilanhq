'use strict';
/* Tiny JSON-file store for LilanHQ (single business, local demo).
 * Everything lives in server/data/store.json. No external dependencies.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA = 2;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const DEFAULT_SETTINGS = {
  businessName: 'Harbour Dental Studio',
  phone: '01 555 0142',
  businessEmail: 'hello@harbourdental.example',
  address: '12 Harbour Street, Dublin',
  tone: 'friendly',
  signature: 'The Harbour Dental Team',
  rules: 'Never promise refunds or discounts. For 1-2 star reviews, apologise and invite the reviewer to call us. Keep replies under 60 words. Never mention medical details.',
  currency: 'EUR',
  quoteValidDays: 14,
  followUpDays: 2,
  gmailLeads: true,
  gmailAutoSync: true,
  accent: 'blue',
  bookingStart: '09:00',
  bookingEnd: '17:00',
  bookingSlotMinutes: 60,
  bookingLeadHours: 2,
  bookingDays: '1,2,3,4,5',
  instagram: '',
  facebookPage: '',
  reviewLink: '',
  logo: '',
  paymentLink: '',
  depositPercent: 0,
  onboardingDone: true,
  linksShared: false,
  aiKey: '',
  aiProvider: 'gemini',
  aiBaseUrl: '',
  model: 'gemini-3.1-flash-lite'
};

const DEFAULT_CATALOGUE = [
  { id: 'c1', name: 'Consultation', price: 40 },
  { id: 'c2', name: 'Check-up & clean', price: 85 },
  { id: 'c3', name: 'Scale & polish', price: 95 },
  { id: 'c4', name: 'White filling (from)', price: 140 },
  { id: 'c5', name: 'Teeth whitening (full course)', price: 320 },
  { id: 'c6', name: 'Crown', price: 650 },
  { id: 'c7', name: 'Root canal (from)', price: 380 },
  { id: 'c8', name: 'Retainer', price: 220 }
];

function newId(prefix) {
  return prefix + '_' + crypto.randomUUID();
}

function pad2(n) { return String(n).padStart(2, '0'); }
function dmy(d) { return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + d.getFullYear(); }
function isoDay(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function daysAgo(now, days) { const d = new Date(now - days * DAY); d.setHours(10, 0, 0, 0); return d; }

function seedState(now) {
  const t = now || Date.now();
  const yr = new Date(t).getFullYear();
  const reviews = [
    {
      id: newId('r'), author: 'Sophie Turner', rating: 5,
      text: "Honestly the best dentist visit I've ever had. The hygienist explained everything and the clinic was spotless. My kids weren't even scared!",
      source: 'Google', createdAt: t - 2 * DAY - 3 * HOUR, status: 'pending', draft: '', draftSource: '', draftNote: ''
    },
    {
      id: newId('r'), author: "Mark O'Brien", rating: 4,
      text: 'Really friendly staff and easy to book. Parking nearby was a bit tricky but the treatment itself was great.',
      source: 'Google', createdAt: t - 5 * DAY - 1 * HOUR, status: 'pending', draft: '', draftSource: '', draftNote: ''
    },
    {
      id: newId('r'), author: 'Daniel Keane', rating: 2,
      text: 'Waited 35 minutes past my appointment time and nobody told me why. The dentist was nice but the front desk seemed overwhelmed.',
      source: 'Google', createdAt: t - 8 * DAY, status: 'pending', draft: '', draftSource: '', draftNote: ''
    },
    {
      id: newId('r'), author: 'Aisha Khan', rating: 5,
      text: 'Emergency appointment on a Friday afternoon and they sorted my cracked tooth the same day. Lifesavers!',
      source: 'Google', createdAt: t - 12 * DAY, status: 'pending', draft: '', draftSource: '', draftNote: ''
    },
    {
      id: newId('r'), author: 'Liam Byrne', rating: 1,
      text: 'Charged more than the quote I was given on the phone. Still waiting on a call back about it.',
      source: 'Google', createdAt: t - 17 * DAY, status: 'pending', draft: '', draftSource: '', draftNote: ''
    }
  ];

  const emails = [
    {
      id: newId('e'), fromName: 'Rachel Doyle', fromEmail: 'rachel.doyle@example.com',
      subject: 'Appointment for a check-up',
      body: "Hi, I'd like to book a check-up and clean sometime next week. Are there any morning slots available? Thanks, Rachel",
      receivedAt: t - 1 * HOUR, category: '', status: 'pending', draft: '', draftSource: '', draftNote: ''
    },
    {
      id: newId('e'), fromName: 'Niall Walsh', fromEmail: 'niall.walsh@example.com',
      subject: 'Question about whitening prices',
      body: 'Hello, how much is the full teeth whitening course, and how long does it take? Do you offer payment plans? Thanks, Niall',
      receivedAt: t - 4 * HOUR, category: '', status: 'pending', draft: '', draftSource: '', draftNote: ''
    },
    {
      id: newId('e'), fromName: 'Grace Murphy', fromEmail: 'grace.murphy@example.com',
      subject: 'Unhappy with my visit yesterday',
      body: "I waited over 40 minutes for my appointment yesterday and nobody apologised or explained why. I'm really disappointed with the service and I'd like someone to call me back.",
      receivedAt: t - 1 * DAY, category: '', status: 'pending', draft: '', draftSource: '', draftNote: ''
    },
    {
      id: newId('e'), fromName: 'Owen Byrne', fromEmail: 'owen.byrne@example.com',
      subject: 'Quote for a crown',
      body: 'Hi, my dentist said I might need a crown. Could you send me a quote for a crown and a check-up? Thanks, Owen',
      receivedAt: t - 1 * DAY - 5 * HOUR, category: '', status: 'pending', draft: '', draftSource: '', draftNote: ''
    }
  ];

  const leads = [
    {
      id: newId('l'), name: 'Sarah Mitchell', contact: '07700 900123', source: 'Website form',
      message: "Hi, I've had a toothache since the weekend and my usual dentist is closed. Can I get an appointment this week?",
      createdAt: t - 20 * 60 * 1000, status: 'new', temperature: '', draft: '', draftSource: '', draftNote: '',
      contactedAt: null, followUpDraft: '', followUpSource: '', followUpNote: '', followUpSent: false, followUpSentAt: null
    },
    {
      id: newId('l'), name: 'James Cooper', contact: '@jamescooper_dm (Instagram)', source: 'Instagram DM',
      message: 'How much do you charge for teeth whitening? Just getting a few prices first.',
      createdAt: t - 3 * HOUR, status: 'new', temperature: '', draft: '', draftSource: '', draftNote: '',
      contactedAt: null, followUpDraft: '', followUpSource: '', followUpNote: '', followUpSent: false, followUpSentAt: null
    },
    {
      id: newId('l'), name: 'Priya Shah', contact: 'priya.shah@example.com', source: 'Email',
      message: "We're thinking about braces for our daughter later this year - just looking for some general info for now.",
      createdAt: t - 1 * DAY, status: 'new', temperature: '', draft: '', draftSource: '', draftNote: '',
      contactedAt: null, followUpDraft: '', followUpSource: '', followUpNote: '', followUpSent: false, followUpSentAt: null
    },
    {
      id: newId('l'), name: 'Tom Reid', contact: '07700 900456', source: 'Website form',
      message: 'Chipped my front tooth this morning - is there any chance of being seen today?',
      createdAt: t - 2 * DAY - 2 * HOUR, status: 'new', temperature: '', draft: '', draftSource: '', draftNote: '',
      contactedAt: null, followUpDraft: '', followUpSource: '', followUpNote: '', followUpSent: false, followUpSentAt: null
    }
  ];

  const quotes = [
    {
      id: newId('q'), ref: 'Q-' + yr + '-0001', customerName: 'Emma Walsh', customerEmail: 'emma.walsh@example.com',
      notes: 'Includes a routine check-up and a scale & polish. Please allow 45 minutes for the appointment.',
      items: [
        { name: 'Check-up & clean', price: 85, qty: 1, lineTotal: 85 },
        { name: 'Scale & polish', price: 95, qty: 1, lineTotal: 95 }
      ],
      total: 180, createdAt: t - 2 * DAY, validUntil: t + 12 * DAY, status: 'draft', sentAt: null
    },
    {
      id: newId('q'), ref: 'Q-' + yr + '-0002', customerName: 'David Byrne', customerEmail: 'david.byrne@example.com',
      notes: 'Whitening course includes custom trays and a follow-up review.',
      items: [
        { name: 'Consultation', price: 40, qty: 1, lineTotal: 40 },
        { name: 'Teeth whitening (full course)', price: 320, qty: 1, lineTotal: 320 }
      ],
      total: 360, createdAt: t - 4 * DAY, validUntil: t + 10 * DAY, status: 'sent', sentAt: t - 3 * DAY
    }
  ];

  const d1 = daysAgo(t, 18);
  const d2 = daysAgo(t, 12);
  const d3 = daysAgo(t, 9);
  const documents = [
    {
      id: newId('d'), title: 'Invoice INV-20418 - Dental Supplies Ltd',
      rawText: 'Dental Supplies Ltd\nInvoice No: INV-20418\nDate: ' + dmy(d1) + '\nDental gloves (box of 100) ' + '\u20ac' + '120.00\nComposite resin kit ' + '\u20ac' + '220.00\nFace masks (box of 50) ' + '\u20ac' + '80.00\nSubtotal: ' + '\u20ac' + '420.00\nVAT (20%): ' + '\u20ac' + '84.00\nTotal: ' + '\u20ac' + '504.00',
      extracted: { docType: 'Invoice', vendor: 'Dental Supplies Ltd', ref: 'INV-20418', date: isoDay(d1), net: 420, vat: 84, total: 504, currency: 'EUR' },
      source: 'template', note: 'Smart template (no AI key needed)', createdAt: t - 2 * DAY
    },
    {
      id: newId('d'), title: 'Receipt RCP-8817 - City Office Supplies',
      rawText: 'City Office Supplies - Receipt\nReceipt No: RCP-8817\nDate: ' + dmy(d2) + '\nA4 paper (box) ' + '\u20ac' + '18.50\nPrinter ink cartridge ' + '\u20ac' + '18.00\nSubtotal: ' + '\u20ac' + '36.50\nVAT: ' + '\u20ac' + '7.30\nTotal: ' + '\u20ac' + '43.80',
      extracted: { docType: 'Receipt', vendor: 'City Office Supplies', ref: 'RCP-8817', date: isoDay(d2), net: 36.5, vat: 7.3, total: 43.8, currency: 'EUR' },
      source: 'template', note: 'Smart template (no AI key needed)', createdAt: t - 1 * DAY
    },
    {
      id: newId('d'), title: 'Enquiry - Laura Byrne',
      rawText: 'From: Laura Byrne <laura.byrne@example.com>\nDate: ' + dmy(d3) + '\nSubject: Enquiry about teeth whitening\n\nHi, I would like to know more about teeth whitening and prices. Thanks, Laura',
      extracted: { docType: 'Enquiry', vendor: 'Laura Byrne', ref: '', date: isoDay(d3), net: null, vat: null, total: null, currency: 'EUR' },
      source: 'template', note: 'Smart template (no AI key needed)', createdAt: t - 8 * HOUR
    }
  ];

  return {
    schema: SCHEMA,
    settings: { ...DEFAULT_SETTINGS, onboardingDone: false },
    reviews,
    emails,
    leads,
    quotes,
    quoteSeq: { [String(yr)]: 2 },
    invoices: [],
    invoiceSeq: {},
    reminders: [],
    documents,
    catalogue: DEFAULT_CATALOGUE.map((c) => ({ ...c })),
    activity: [],
    notifications: [],
    gmail: { clientId: '', clientSecret: '', redirectUri: '', tokens: null, lastSyncAt: null, lastError: '', oauthState: '', oauthStateAt: 0 },
    auth: { email: '', name: '', salt: '', hash: '', sessionSecret: crypto.randomBytes(32).toString('hex'), sessionVersion: 1, createdAt: 0 },
    push: { publicKey: '', privateKey: '', subscriptions: [] },
    sms: { accountSid: '', authToken: '', from: '', to: '', enabled: false, autoTextBack: true, forwardTo: '', missedText: '', ringSeconds: 18, cooldownHours: 24, lastError: '', lastSentAt: 0 },
    whatsapp: { verifyToken: crypto.randomBytes(12).toString('hex'), appSecret: '' },
    webhook: { url: '', enabled: false, lastError: '', lastSentAt: 0 },
    gcal: { tokens: null, lastSyncAt: null, lastError: '', oauthState: '', oauthStateAt: 0, calendarId: 'primary' },
    gbp: { tokens: null, lastSyncAt: null, lastError: '', oauthState: '', oauthStateAt: 0, accountName: '', locationName: '' },
    staff: [],
    gmailIgnored: []
  };
}

function deriveQuoteSeq(quotes) {
  const seq = {};
  for (const q of quotes || []) {
    const m = String(q.ref || '').match(/^Q-(\d{4})-(\d+)$/);
    if (m) seq[m[1]] = Math.max(Number(seq[m[1]]) || 0, Number(m[2]));
  }
  return seq;
}

function deriveInvoiceSeq(invoices) {
  const seq = {};
  for (const inv of invoices || []) {
    const m = String(inv.ref || '').match(/^INV-(\d{4})-(\d+)$/);
    if (m) seq[m[1]] = Math.max(Number(seq[m[1]]) || 0, Number(m[2]));
  }
  return seq;
}

function normalizeState(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.reviews)) return null;
  parsed.settings = { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) };
  parsed.activity = Array.isArray(parsed.activity) ? parsed.activity : [];
  if (parsed.schema !== SCHEMA) {
    // Upgrade an older review-only demo store: keep every collection that already exists,
    // only add the collections that are missing from the seed.
    const seed = seedState(Date.now());
    if (!Array.isArray(parsed.emails)) parsed.emails = seed.emails;
    if (!Array.isArray(parsed.leads)) parsed.leads = seed.leads;
    if (!Array.isArray(parsed.quotes)) parsed.quotes = seed.quotes;
    if (!Array.isArray(parsed.documents)) parsed.documents = seed.documents;
    if (!Array.isArray(parsed.catalogue) || !parsed.catalogue.length) parsed.catalogue = seed.catalogue;
    parsed.schema = SCHEMA;
  }
  parsed.emails = Array.isArray(parsed.emails) ? parsed.emails : [];
  parsed.leads = Array.isArray(parsed.leads) ? parsed.leads : [];
  parsed.quotes = Array.isArray(parsed.quotes) ? parsed.quotes : [];
  parsed.invoices = Array.isArray(parsed.invoices) ? parsed.invoices : [];
  if (!parsed.invoiceSeq || typeof parsed.invoiceSeq !== 'object') parsed.invoiceSeq = deriveInvoiceSeq(parsed.invoices);
  parsed.reminders = Array.isArray(parsed.reminders) ? parsed.reminders : [];
  parsed.documents = Array.isArray(parsed.documents) ? parsed.documents : [];
  if (!Array.isArray(parsed.catalogue) || !parsed.catalogue.length) parsed.catalogue = DEFAULT_CATALOGUE.map((c) => ({ ...c }));
  if (!parsed.quoteSeq || typeof parsed.quoteSeq !== 'object') parsed.quoteSeq = deriveQuoteSeq(parsed.quotes);
  if (!Array.isArray(parsed.notifications)) parsed.notifications = [];
  if (!Array.isArray(parsed.gmailIgnored)) parsed.gmailIgnored = [];
  parsed.gmail = Object.assign({ clientId: '', clientSecret: '', redirectUri: '', tokens: null, lastSyncAt: null, lastError: '', oauthState: '', oauthStateAt: 0 }, parsed.gmail || {});
  parsed.auth = Object.assign({ email: '', name: '', salt: '', hash: '', sessionSecret: crypto.randomBytes(32).toString('hex'), sessionVersion: 1, createdAt: 0 }, parsed.auth || {});
  if (!parsed.auth.sessionSecret) parsed.auth.sessionSecret = crypto.randomBytes(32).toString('hex');
  parsed.push = Object.assign({ publicKey: '', privateKey: '', subscriptions: [] }, parsed.push || {});
  if (!Array.isArray(parsed.push.subscriptions)) parsed.push.subscriptions = [];
  parsed.sms = Object.assign({ accountSid: '', authToken: '', from: '', to: '', enabled: false, autoTextBack: true, forwardTo: '', missedText: '', ringSeconds: 18, cooldownHours: 24, lastError: '', lastSentAt: 0 }, parsed.sms || {});
  parsed.whatsapp = Object.assign({ verifyToken: crypto.randomBytes(12).toString('hex'), appSecret: '' }, parsed.whatsapp || {});
  if (!parsed.whatsapp.verifyToken) parsed.whatsapp.verifyToken = crypto.randomBytes(12).toString('hex');
  parsed.webhook = Object.assign({ url: '', enabled: false, lastError: '', lastSentAt: 0 }, parsed.webhook || {});
  parsed.gcal = Object.assign({ tokens: null, lastSyncAt: null, lastError: '', oauthState: '', oauthStateAt: 0, calendarId: 'primary' }, parsed.gcal || {});
  parsed.gbp = Object.assign({ tokens: null, lastSyncAt: null, lastError: '', oauthState: '', oauthStateAt: 0, accountName: '', locationName: '' }, parsed.gbp || {});
  parsed.staff = Array.isArray(parsed.staff) ? parsed.staff : [];
  return parsed;
}

const FULL_ID_RE = /^[a-z]+_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_PREFIX = { reviews: 'r', emails: 'e', leads: 'l', quotes: 'q', invoices: 'i', reminders: 'm', documents: 'd', activity: 'a', notifications: 'n' };

/* Older stores (and imported workspaces) may hold short 8-hex ids from before public links used full UUIDs.
 * Upgrade every record id and keep activity/notification references pointing at the renamed items. */
function migrateLegacyIds(st) {
  if (!st || typeof st !== 'object') return false;
  let changed = false;
  const maps = {};
  for (const name of Object.keys(ID_PREFIX)) {
    const list = Array.isArray(st[name]) ? st[name] : [];
    const map = new Map();
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '');
      if (FULL_ID_RE.test(id)) continue;
      const nextId = newId(ID_PREFIX[name]);
      if (id) map.set(id, nextId);
      item.id = nextId;
      changed = true;
    }
    maps[name] = map;
  }
  for (const name of ['activity', 'notifications']) {
    for (const item of (Array.isArray(st[name]) ? st[name] : [])) {
      if (!item || typeof item !== 'object' || !item.itemId) continue;
      const map = maps[String(item.module || '')];
      if (map && map.has(String(item.itemId))) { item.itemId = map.get(String(item.itemId)); changed = true; continue; }
      for (const m of Object.keys(maps)) {
        if (maps[m].has(String(item.itemId))) { item.itemId = maps[m].get(String(item.itemId)); changed = true; break; }
      }
    }
  }
  return changed;
}

function createStore(dataDir, createOpts) {
  const hooks = createOpts || {};
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'store.json');
  let state = null;

  function readDisk() {
    if (!fs.existsSync(file)) return null;
    try {
      return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (err) {
      try { fs.copyFileSync(file, file + '.corrupt-' + Date.now()); } catch (_) {}
      return null;
    }
  }

  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
    if (typeof hooks.onSave === 'function') { try { hooks.onSave(); } catch (_) {} }
  }

  function load() {
    state = readDisk();
    if (!state) {
      state = seedState();
      save();
    } else if (migrateLegacyIds(state)) {
      save();
    }
  }
  load();

  function publicSettings() {
    const s = state.settings;
    return {
      businessName: s.businessName, phone: s.phone, tone: s.tone, signature: s.signature,
      rules: s.rules, model: s.model, hasKey: Boolean(s.aiKey),
      aiProvider: s.aiProvider || 'gemini', aiBaseUrl: s.aiBaseUrl || '',
      businessEmail: s.businessEmail || '', address: s.address || '',
      currency: s.currency || 'EUR', quoteValidDays: Number(s.quoteValidDays) || 14, followUpDays: Number(s.followUpDays) || 2,
      gmailLeads: s.gmailLeads !== false, gmailAutoSync: s.gmailAutoSync !== false,
      accent: s.accent || 'blue',
      bookingStart: s.bookingStart || '09:00', bookingEnd: s.bookingEnd || '17:00',
      bookingSlotMinutes: Number(s.bookingSlotMinutes) || 60, bookingLeadHours: s.bookingLeadHours == null ? 2 : Number(s.bookingLeadHours),
      bookingDays: s.bookingDays || '1,2,3,4,5',
      instagram: s.instagram || '', facebookPage: s.facebookPage || '', reviewLink: s.reviewLink || '',
      paymentLink: s.paymentLink || '', depositPercent: Number(s.depositPercent) || 0, logo: s.logo || '',
      onboardingDone: s.onboardingDone !== false,
      linksShared: s.linksShared === true
    };
  }

  function getSettings() { return state.settings; }
  function getActivity() { return state.activity; }
  function getCatalogue() { return state.catalogue; }

  function getCollection(name) { return state[name]; }
  function getItem(name, id) { return state[name].find((x) => x.id === id) || null; }
  function addItem(name, item) { state[name].unshift(item); save(); return item; }
  function updateItem(name, id, patch) {
    const item = getItem(name, id);
    if (!item) return null;
    Object.assign(item, patch);
    save();
    return item;
  }
  function deleteItem(name, id) {
    const before = state[name].length;
    state[name] = state[name].filter((x) => x.id !== id);
    if (state[name].length === before) return false;
    save();
    return true;
  }

  /* Reviews helpers kept for existing callers/tests */
  function getReviews() { return state.reviews; }
  function getReview(id) { return getItem('reviews', id); }
  function addReview(data) {
    const review = {
      id: newId('r'), author: data.author, rating: data.rating, text: data.text, source: data.source || 'Google',
      createdAt: Date.now(), status: 'pending', draft: '', draftSource: '', draftNote: ''
    };
    return addItem('reviews', review);
  }
  function updateReview(id, patch) { return updateItem('reviews', id, patch); }
  function deleteReview(id) { return deleteItem('reviews', id); }

  function addActivity(entry) {
    const item = { id: newId('a'), at: Date.now(), ...entry };
    state.activity.unshift(item);
    if (state.activity.length > 200) state.activity.length = 200;
    save();
    return item;
  }

  function updateSettings(patch) {
    const s = state.settings;
    const strKeys = ['businessName', 'phone', 'tone', 'signature', 'rules', 'model', 'aiKey', 'aiProvider', 'aiBaseUrl', 'businessEmail', 'address', 'currency', 'accent', 'bookingStart', 'bookingEnd', 'bookingDays', 'instagram', 'facebookPage', 'reviewLink', 'paymentLink', 'logo'];
    const numKeys = ['quoteValidDays', 'followUpDays', 'bookingSlotMinutes', 'bookingLeadHours', 'depositPercent'];
    for (const k of strKeys) {
      if (Object.prototype.hasOwnProperty.call(patch, k) && typeof patch[k] === 'string') s[k] = patch[k].trim();
    }
    for (const k of numKeys) {
      if (Object.prototype.hasOwnProperty.call(patch, k) && typeof patch[k] === 'number' && Number.isFinite(patch[k])) s[k] = Math.round(patch[k]);
    }
    if (typeof patch.gmailLeads === 'boolean') s.gmailLeads = patch.gmailLeads;
    if (typeof patch.gmailAutoSync === 'boolean') s.gmailAutoSync = patch.gmailAutoSync;
    if (typeof patch.onboardingDone === 'boolean') s.onboardingDone = patch.onboardingDone;
    if (typeof patch.linksShared === 'boolean') s.linksShared = patch.linksShared;
    save();
    return s;
  }

  function replaceCatalogue(items) {
    state.catalogue = (items || []).map((c) => ({ id: 'c_' + crypto.randomUUID().slice(0, 6), name: String(c.name).slice(0, 80), price: Math.round((Number(c.price) || 0) * 100) / 100 }));
    save();
    return state.catalogue;
  }

  function addCatalogueItem(name, price) {
    const item = { id: 'c_' + crypto.randomUUID().slice(0, 6), name, price };
    state.catalogue.push(item);
    save();
    return item;
  }

  function updateCatalogueItem(id, patch) {
    const item = state.catalogue.find((c) => c.id === id);
    if (!item) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) item.name = patch.name.trim().slice(0, 80);
    if (typeof patch.price === 'number' && Number.isFinite(patch.price)) item.price = Math.max(0, Math.round(patch.price * 100) / 100);
    save();
    return item;
  }

  function deleteCatalogueItem(id) {
    const before = state.catalogue.length;
    state.catalogue = state.catalogue.filter((c) => c.id !== id);
    if (state.catalogue.length === before) return false;
    save();
    return true;
  }

  /* Monotonic quote reference counter per year: deleting a quote never frees its number. */
  function nextQuoteRef(now) {
    const yr = new Date(now || Date.now()).getFullYear();
    const key = String(yr);
    let max = Number(state.quoteSeq && state.quoteSeq[key]) || 0;
    for (const q of state.quotes) {
      const m = String(q.ref || '').match(/^Q-(\d{4})-(\d+)$/);
      if (m && Number(m[1]) === yr) max = Math.max(max, Number(m[2]));
    }
    const next = max + 1;
    state.quoteSeq = state.quoteSeq || {};
    state.quoteSeq[key] = next;
    save();
    return 'Q-' + yr + '-' + String(next).padStart(4, '0');
  }

  /* Monotonic invoice reference counter per year: deleting an invoice never frees its number. */
  function nextInvoiceRef(now) {
    const yr = new Date(now || Date.now()).getFullYear();
    const key = String(yr);
    let max = Number(state.invoiceSeq && state.invoiceSeq[key]) || 0;
    for (const inv of state.invoices || []) {
      const m = String(inv.ref || '').match(/^INV-(\d{4})-(\d+)$/);
      if (m && Number(m[1]) === yr) max = Math.max(max, Number(m[2]));
    }
    const next = max + 1;
    state.invoiceSeq = state.invoiceSeq || {};
    state.invoiceSeq[key] = next;
    save();
    return 'INV-' + yr + '-' + String(next).padStart(4, '0');
  }

  function addNotification(entry) {
    const item = { id: newId('n'), at: Date.now(), read: false, ...entry };
    state.notifications.unshift(item);
    if (state.notifications.length > 100) state.notifications.length = 100;
    save();
    return item;
  }

  function getNotifications() { return state.notifications; }

  function markNotificationsRead(ids) {
    const set = Array.isArray(ids) && ids.length ? new Set(ids) : null;
    let changed = false;
    for (const n of state.notifications) {
      if (!n.read && (!set || set.has(n.id))) { n.read = true; changed = true; }
    }
    if (changed) save();
    return state.notifications;
  }

  function getGmail() { return state.gmail; }

  function updateGmail(patch) {
    state.gmail = Object.assign({}, state.gmail, patch || {});
    save();
    return state.gmail;
  }

  function getAuth() { return state.auth; }
  function updateAuth(patch) { state.auth = Object.assign({}, state.auth, patch || {}); save(); return state.auth; }
  function getPush() { return state.push; }
  function updatePush(patch) { state.push = Object.assign({}, state.push, patch || {}); save(); return state.push; }
  function getSms() { return state.sms; }
  function updateSms(patch) { state.sms = Object.assign({}, state.sms, patch || {}); save(); return state.sms; }
  function getWhatsapp() { return state.whatsapp; }
  function updateWhatsapp(patch) { state.whatsapp = Object.assign({}, state.whatsapp, patch || {}); save(); return state.whatsapp; }
  function getWebhook() { return state.webhook; }
  function updateWebhook(patch) { state.webhook = Object.assign({}, state.webhook, patch || {}); save(); return state.webhook; }
  function getGcal() { return state.gcal; }
  function updateGcal(patch) { state.gcal = Object.assign({}, state.gcal, patch || {}); save(); return state.gcal; }
  function getGbp() { return state.gbp; }
  function updateGbp(patch) { state.gbp = Object.assign({}, state.gbp, patch || {}); save(); return state.gbp; }
  function getStaff() { return state.staff; }
  function persist() { save(); }

  const backupDir = path.join(dataDir, 'backups');
  function backupNow() {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = 'store-' + stamp + '.json';
    const target = path.join(backupDir, name);
    fs.writeFileSync(target, JSON.stringify(state, null, 2));
    const files = fs.readdirSync(backupDir).filter((f) => /^store-\d{14}\.json$/.test(f)).sort();
    while (files.length > 14) { try { fs.unlinkSync(path.join(backupDir, files.shift())); } catch (_) {} }
    return { name, size: fs.statSync(target).size, at: Date.now() };
  }
  function listBackups() {
    if (!fs.existsSync(backupDir)) return [];
    return fs.readdirSync(backupDir).filter((f) => /^store-\d{14}\.json$/.test(f)).sort().reverse().map((f) => {
      const s = fs.statSync(path.join(backupDir, f));
      return { name: f, size: s.size, at: s.mtimeMs };
    });
  }
  function getBackupFile(name) {
    if (!/^store-\d{14}\.json$/.test(String(name || ''))) return null;
    const p = path.join(backupDir, name);
    return fs.existsSync(p) ? p : null;
  }
  function restoreBackup(name) {
    const src = getBackupFile(name);
    if (!src) return false;
    try {
      const parsed = normalizeState(JSON.parse(fs.readFileSync(src, 'utf8')));
      if (!parsed) return false;
      const keepAuth = state && state.auth ? { ...state.auth } : null;
      state = parsed;
      if (keepAuth) state.auth = keepAuth; // never lock the current owner out
      save();
      return true;
    } catch (_) { return false; }
  }

  function applyPreset(preset, full) {
    if (!preset) return state;
    if (preset.settings) state.settings = Object.assign({}, state.settings, preset.settings);
    if (Array.isArray(preset.catalogue)) state.catalogue = preset.catalogue.map((c, i) => ({ id: 'c' + (i + 1), name: String(c.name), price: Number(c.price) || 0 }));
    if (full) {
      state.settings.onboardingDone = true;
      const now = Date.now();
      const s = preset.samples || {};
      state.reviews = (s.reviews || []).map((r, i) => ({ id: newId('r'), author: r.author, rating: r.rating, text: r.text, source: 'Google', createdAt: now - (i + 1) * 7200000, status: 'pending', draft: '', draftSource: '', draftNote: '' }));
      state.emails = (s.emails || []).map((e, i) => ({ id: newId('e'), fromName: e.fromName, fromEmail: e.fromEmail, subject: e.subject, body: e.body, receivedAt: now - (i + 1) * 3600000, category: '', status: 'pending', draft: '', draftSource: '', draftNote: '', source: 'Sample' }));
      state.leads = (s.leads || []).map((l, i) => ({ id: newId('l'), name: l.name, contact: l.contact, source: l.source || 'Website form', message: l.message, createdAt: now - (i + 1) * 3600000, status: l.status || 'new', temperature: '', draft: '', draftSource: '', draftNote: '', contactedAt: null, followUpDraft: '', followUpSource: '', followUpNote: '', followUpSent: false, followUpSentAt: null }));
      // Booked sample appointments (tomorrow / in 2 days) so the Calendar and Today match the demo video.
      for (const b of (Array.isArray(s.bookings) ? s.bookings : [])) {
        const d = new Date(now);
        d.setDate(d.getDate() + (Number(b.dayOffset) || 1));
        d.setHours(Number(b.hour) || 9, Number(b.minute) || 0, 0, 0);
        const start = d.getTime();
        const end = start + 60 * 60000;
        const label = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
        const booking = { start, end, service: b.service, price: b.price != null ? b.price : null, uid: crypto.randomUUID(), label };
        state.leads.push({ id: newId('l'), name: b.name, contact: b.contact, source: 'Website booking', message: 'Booked ' + b.service + ' for ' + label, createdAt: now - 2 * 3600000, status: 'booked', temperature: 'hot', draft: '', draftSource: '', draftNote: '', contactedAt: now - 3600000, followUpDraft: '', followUpSource: '', followUpNote: '', followUpSent: false, followUpSentAt: null, booking, bookedAt: now - 3600000 });
      }
      // Sample quotes (one sent with a follow-up due, one accepted).
      state.quotes = (Array.isArray(s.quotes) ? s.quotes : []).map((q, i) => {
        const created = now - (Number(q.daysAgo) || (i + 1)) * DAY;
        const validUntil = created + 14 * DAY;
        const items = (q.items || []).map((it) => {
          const cat = state.catalogue.find((c) => c.name === it.name) || {};
          const price = Number(it.price) || Number(cat.price) || 0;
          const qty = Number(it.qty) || 1;
          return { name: it.name, price, qty, lineTotal: Math.round(price * qty * 100) / 100 };
        });
        const total = Math.round(items.reduce((sum, it) => sum + it.lineTotal, 0) * 100) / 100;
        const ref = 'Q-' + new Date(created).getFullYear() + '-' + String(i + 1).padStart(4, '0');
        const quote = { id: newId('q'), ref, customerName: q.customerName, customerEmail: q.customerEmail, notes: q.notes || '', items, total, createdAt: created, validUntil, status: q.status || 'sent', sentAt: (q.status === 'sent' || q.status === 'accepted') ? created + 3600000 : null };
        if (quote.status === 'sent') { quote.followUpAt = q.followUpDue ? now - 3600000 : created + 2 * DAY; quote.followUpSentAt = null; }
        if (quote.status === 'accepted') { quote.decidedAt = created + 2 * DAY; quote.followUpAt = null; }
        return quote;
      });
      state.quoteSeq = deriveQuoteSeq(state.quotes);
      // Sample invoice for the accepted quote so the money loop (quote -> invoice -> paid) is visible in the demo.
      state.invoices = [];
      const accQuote = state.quotes.find((q) => q.status === 'accepted');
      if (accQuote) {
        const invCreated = now - 1 * DAY;
        state.invoices.push({
          id: newId('i'), ref: 'INV-' + new Date(invCreated).getFullYear() + '-0001', quoteId: accQuote.id, quoteRef: accQuote.ref,
          customerName: accQuote.customerName, customerEmail: accQuote.customerEmail, notes: accQuote.notes || '',
          items: accQuote.items.map((it) => ({ ...it })), total: accQuote.total, currency: accQuote.currency || 'EUR',
          status: 'unpaid', createdAt: invCreated, dueAt: invCreated + 14 * DAY, sentAt: invCreated + 3600000, emailedAt: invCreated + 3600000,
          paidAt: null, reviewRequestedAt: null, lastReminderAt: null
        });
      }
      state.invoiceSeq = deriveInvoiceSeq(state.invoices);
      state.reminders = [];
      // Sample extracted document.
      state.documents = (Array.isArray(s.documents) ? s.documents : []).map((d, i) => ({
        id: newId('d'), title: 'Invoice ' + d.ref + ' - ' + d.vendor, rawText: d.rawText || '',
        extracted: { docType: 'Invoice', vendor: d.vendor, ref: d.ref, date: d.date || isoDay(new Date(now - 3 * DAY)), net: d.net, vat: d.vat, total: d.total, currency: d.currency || 'EUR' },
        source: 'template', note: 'Smart template (no AI key needed)', createdAt: now - (i + 1) * 6 * 3600000
      }));
      // A little history and one notification so the workspace looks lived-in.
      state.activity = [];
      state.notifications = [];
      const acc = state.quotes.find((q) => q.status === 'accepted');
      if (state.documents[0]) state.activity.push({ id: newId('a'), at: now - 4 * 3600000, module: 'documents', type: 'doc_saved', itemId: state.documents[0].id, who: state.documents[0].extracted.vendor, label: state.documents[0].extracted.docType });
      if (acc) {
        state.activity.push({ id: newId('a'), at: now - 3 * 3600000, module: 'quotes', type: 'quote_sent', itemId: acc.id, who: acc.customerName, label: acc.ref });
        state.activity.push({ id: newId('a'), at: now - 2 * 3600000, module: 'quotes', type: 'quote_accepted', itemId: acc.id, who: acc.customerName, label: acc.ref });
        state.notifications.push({ id: newId('n'), at: now - 2 * 3600000, read: false, module: 'quotes', type: 'quote_accepted', itemId: acc.id, title: 'Quote ' + acc.ref + ' accepted', body: acc.customerName + ' accepted the quote.' });
      }
      const seedInv = state.invoices[0];
      if (seedInv) {
        state.activity.push({ id: newId('a'), at: now - 3600000, module: 'invoices', type: 'invoice_sent', itemId: seedInv.id, who: seedInv.customerName, label: seedInv.ref });
      }
      state.activity.sort((a, b) => b.at - a.at);
    }
    save();
    return state;
  }

  function importWorkspace(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Object.assign(new Error('That file is not a LilanHQ workspace export.'), { status: 400 });
    const collections = ['reviews', 'emails', 'leads', 'quotes', 'invoices', 'reminders', 'documents', 'activity', 'notifications'];
    for (const k of collections) {
      if (data[k] !== undefined && !Array.isArray(data[k])) throw Object.assign(new Error('Invalid workspace file (' + k + ' must be a list).'), { status: 400 });
      if (Array.isArray(data[k]) && data[k].length > 5000) throw Object.assign(new Error('Workspace file is too large.'), { status: 413 });
    }
    const settings = Object.assign({}, state.settings);
    if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
      const allowed = ['businessName', 'phone', 'businessEmail', 'address', 'tone', 'signature', 'rules', 'currency', 'quoteValidDays', 'followUpDays', 'gmailLeads', 'gmailAutoSync', 'accent', 'bookingStart', 'bookingEnd', 'bookingSlotMinutes', 'bookingLeadHours', 'bookingDays', 'instagram', 'facebookPage', 'reviewLink', 'onboardingDone'];
      for (const k of allowed) if (data.settings[k] !== undefined) settings[k] = data.settings[k];
    }
    state.settings = Object.assign({}, DEFAULT_SETTINGS, settings);
    if (Array.isArray(data.catalogue) && data.catalogue.length) {
      state.catalogue = data.catalogue.slice(0, 100).map((c) => ({ id: 'c_' + crypto.randomUUID().slice(0, 6), name: String((c && c.name) || 'Service').slice(0, 80), price: Math.max(0, Number(c && c.price) || 0) }));
    }
    state.reviews = Array.isArray(data.reviews) ? data.reviews : [];
    state.emails = Array.isArray(data.emails) ? data.emails : [];
    state.leads = Array.isArray(data.leads) ? data.leads : [];
    state.quotes = Array.isArray(data.quotes) ? data.quotes : [];
    state.invoices = Array.isArray(data.invoices) ? data.invoices : [];
    state.reminders = Array.isArray(data.reminders) ? data.reminders : [];
    state.documents = Array.isArray(data.documents) ? data.documents : [];
    state.activity = Array.isArray(data.activity) ? data.activity.slice(0, 200) : [];
    state.notifications = Array.isArray(data.notifications) ? data.notifications.slice(0, 100) : [];
    migrateLegacyIds(state);
    state.quoteSeq = deriveQuoteSeq(state.quotes);
    state.invoiceSeq = deriveInvoiceSeq(state.invoices);
    save();
    return state;
  }

  function clearWorkspace() {
    const keepSettings = { ...state.settings };
    const keepCatalogue = state.catalogue.map((c) => ({ ...c }));
    const keepSeq = { ...(state.quoteSeq || {}) };
    const keepInvSeq = { ...(state.invoiceSeq || {}) };
    const keepGmail = state.gmail ? { ...state.gmail } : null;
    const keepAuth = state.auth ? { ...state.auth } : null;
    const keepPush = state.push ? { ...state.push } : null;
    const keepSms = state.sms ? { ...state.sms } : null;
    const keepWhatsapp = state.whatsapp ? { ...state.whatsapp } : null;
    const keepWebhook = state.webhook ? { ...state.webhook } : null;
    const keepGcal = state.gcal ? { ...state.gcal } : null;
    const keepGbp = state.gbp ? { ...state.gbp } : null;
    const keepStaff = Array.isArray(state.staff) ? state.staff.map((s) => ({ ...s })) : [];
    state = seedState();
    state.settings = keepSettings;
    state.catalogue = keepCatalogue;
    state.quoteSeq = keepSeq;
    state.invoiceSeq = keepInvSeq;
    if (keepGmail) state.gmail = keepGmail;
    if (keepAuth) state.auth = keepAuth;
    if (keepPush) state.push = keepPush;
    if (keepSms) state.sms = keepSms;
    if (keepWhatsapp) state.whatsapp = keepWhatsapp;
    if (keepWebhook) state.webhook = keepWebhook;
    if (keepGcal) state.gcal = keepGcal;
    if (keepGbp) state.gbp = keepGbp;
    state.staff = keepStaff;
    state.reviews = [];
    state.emails = [];
    state.leads = [];
    state.quotes = [];
    state.invoices = [];
    state.reminders = [];
    state.documents = [];
    state.activity = [];
    state.notifications = [];
    save();
    return state;
  }

  function resetDemo() {
    const keepSettings = { ...state.settings };
    const keepGmail = state.gmail ? { ...state.gmail } : null;
    const keepAuth = state.auth ? { ...state.auth } : null;
    const keepPush = state.push ? { ...state.push } : null;
    const keepSms = state.sms ? { ...state.sms } : null;
    const keepWhatsapp = state.whatsapp ? { ...state.whatsapp } : null;
    const keepWebhook = state.webhook ? { ...state.webhook } : null;
    const keepGcal = state.gcal ? { ...state.gcal } : null;
    const keepGbp = state.gbp ? { ...state.gbp } : null;
    const keepStaff = Array.isArray(state.staff) ? state.staff.map((s) => ({ ...s })) : [];
    state = seedState();
    state.settings = keepSettings; // the business voice + saved AI key survive a demo data reset
    if (keepGmail) state.gmail = keepGmail; // Gmail connection survives a demo data reset
    if (keepAuth) state.auth = keepAuth; // login survives a demo data reset
    if (keepPush) state.push = keepPush;
    if (keepSms) state.sms = keepSms;
    if (keepWhatsapp) state.whatsapp = keepWhatsapp;
    if (keepWebhook) state.webhook = keepWebhook;
    if (keepGcal) state.gcal = keepGcal;
    if (keepGbp) state.gbp = keepGbp;
    state.staff = keepStaff;
    save();
    return state;
  }

  return {
    publicSettings, getSettings, getActivity, getCatalogue,
    getCollection, getItem, addItem, updateItem, deleteItem,
    addCatalogueItem, updateCatalogueItem, deleteCatalogueItem, replaceCatalogue, nextQuoteRef, nextInvoiceRef,
    addNotification, getNotifications, markNotificationsRead,
    applyPreset,
    getGmail, updateGmail,
    getAuth, updateAuth, getPush, updatePush, getSms, updateSms, getWhatsapp, updateWhatsapp, getWebhook, updateWebhook, getGcal, updateGcal, getGbp, updateGbp, getStaff, persist,
    backupNow, listBackups, restoreBackup, getBackupFile,
    getReviews, getReview, addReview, updateReview, deleteReview,
    addActivity, updateSettings, resetDemo, clearWorkspace, importWorkspace,
    DEFAULT_SETTINGS
  };
}

module.exports = { createStore, DEFAULT_SETTINGS, DEFAULT_CATALOGUE, seedState, normalizeState, newId };
