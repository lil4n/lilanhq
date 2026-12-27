'use strict';
/* LilanHQ - zero-dependency Node HTTP server.
 * Modules: Reviews, Emails, Leads, Quotes, Documents.
 * Run: node server/server.js   (PORT=8899, HOST=127.0.0.1)
 * Optional: REVIEW_AI_KEY=...  (explicit AI key; otherwise set it in Settings or use template mode)
 */
const http = require('node:http');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile, execFileSync } = require('node:child_process');
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const path = require('node:path');
const { createStore, newId } = require('./lib/store');
const { templateReply, draftReply } = require('./lib/reply');
const { classifyEmail, draftEmailReply, templateEmailReply } = require('./lib/emails');
const { temperatureOf, draftLeadReply, draftLeadFollowUp, templateLeadReply } = require('./lib/leads');
const { buildQuote, quoteDocumentHtml, round2 } = require('./lib/quotes');
const invoicesLib = require('./lib/invoices');
const { extractDocument, sanitizeExtracted, titleFor, DOC_TYPES, CURRENCIES } = require('./lib/documents');
const gmailLib = require('./lib/gmail');
const authLib = require('./lib/auth');
const webpushLib = require('./lib/webpush');
const bookingLib = require('./lib/booking');
const gcalLib = require('./lib/gcal');
const gbpLib = require('./lib/gbp');
const pdftext = require('./lib/pdftext');
const aiLib = require('./lib/ai');
const netLib = require('./lib/net');
const stateSyncLib = require('./lib/state-sync');
const { PRESETS, PLUMBER } = require('./lib/presets');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MAX_BODY = 1024 * 1024;
const TONE_SET = new Set(['friendly', 'professional', 'warm', 'casual']);
const LEAD_STATUSES = new Set(['new', 'contacted', 'booked', 'cold', 'archived']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GMAIL_POLL_MINUTES = (() => { const n = Number(process.env.GMAIL_POLL_MINUTES); return Number.isFinite(n) && n >= 0 ? n : 2; })();
const BACKUP_HOURS = (() => { const n = Number(process.env.BACKUP_HOURS); return Number.isFinite(n) && n >= 0 ? n : 6; })();

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.vtt': 'text/vtt; charset=utf-8',
  '.pdf': 'application/pdf',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2'
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body)
  });
  res.end(body);
}

function html(res, code, body) {
  res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, maxBytes) {
  const limit = maxBytes || MAX_BODY;
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (c) => {
      if (tooLarge) return;
      size += c.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('Body too large (max ' + Math.max(1, Math.round(limit / (1024 * 1024))) + ' MB).'), { status: 413 }));
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(Object.assign(new Error('JSON object expected'), { status: 400 }));
        }
        resolve(parsed);
      } catch (_) {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function twilioSignature(authToken, urlStr, params) {
  // Twilio's request validator: HMAC-SHA1 over the full URL followed by sorted key+value pairs (POST form params).
  const keys = Object.keys(params || {}).sort();
  let data = String(urlStr || '');
  for (const k of keys) data += k + String(params[k]);
  return crypto.createHmac('sha1', String(authToken || '')).update(Buffer.from(data, 'utf8')).digest('base64');
}

function parseFormBody(raw) {
  const sp = new URLSearchParams(String(raw || ''));
  const o = {};
  for (const [k, v] of sp.entries()) o[k] = v;
  return o;
}

function xmlEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large (max 1 MB).'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cleanStr(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n/g, '\n').trim().slice(0, max);
}

function tooLong(v, max) {
  return typeof v === 'string' && v.replace(/\r\n/g, '\n').trim().length > max;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (_) { return null; }
}

function sanitizeSettingsPatch(body) {
  const out = {};
  const strs = ['businessName', 'phone', 'tone', 'signature', 'rules', 'model', 'aiProvider', 'aiBaseUrl', 'businessEmail', 'address', 'currency', 'accent', 'bookingStart', 'bookingEnd', 'bookingDays', 'instagram', 'facebookPage', 'reviewLink', 'paymentLink'];
  for (const k of strs) if (typeof body[k] === 'string') out[k] = cleanStr(body[k], 2000);
  if (typeof body.logo === 'string') out.logo = body.logo;
  if (typeof body.depositPercent === 'number' && Number.isFinite(body.depositPercent)) out.depositPercent = Math.round(body.depositPercent);
  if (body.clearAiKey === true) out.aiKey = '';
  else if (typeof body.aiKey === 'string' && body.aiKey.trim()) out.aiKey = body.aiKey.trim().slice(0, 200);
  if (typeof body.quoteValidDays === 'number' && Number.isFinite(body.quoteValidDays)) out.quoteValidDays = Math.round(body.quoteValidDays);
  if (typeof body.followUpDays === 'number' && Number.isFinite(body.followUpDays)) out.followUpDays = Math.round(body.followUpDays);
  if (typeof body.gmailLeads === 'boolean') out.gmailLeads = body.gmailLeads;
  if (typeof body.gmailAutoSync === 'boolean') out.gmailAutoSync = body.gmailAutoSync;
  if (typeof body.onboardingDone === 'boolean') out.onboardingDone = body.onboardingDone;
  if (typeof body.linksShared === 'boolean') out.linksShared = body.linksShared;
  if (typeof body.bookingSlotMinutes === 'number' && Number.isFinite(body.bookingSlotMinutes)) out.bookingSlotMinutes = Math.round(body.bookingSlotMinutes);
  if (typeof body.bookingLeadHours === 'number' && Number.isFinite(body.bookingLeadHours)) out.bookingLeadHours = Math.round(body.bookingLeadHours);
  return out;
}

function looksLikeLeadEmail(parsed, ownerEmail) {
  if (!parsed || parsed.bulk) return false;
  const fromEmail = String(parsed.fromEmail || '').toLowerCase().trim();
  if (!EMAIL_RE.test(fromEmail)) return false;
  if (ownerEmail && fromEmail === String(ownerEmail).toLowerCase().trim()) return false;
  if (/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|alerts?|news|newsletter|marketing|promo(tions?)?|updates?|billing|receipts?|orders?|support|admin|system|automated|mail|calendar(-notification)?|drive-shares?|bounces?|returns?|feedback|survey|digest)[+.\-_0-9]*@/i.test(fromEmail)) return false;
  const text = (String(parsed.subject || '') + '\n' + String(parsed.body || '')).toLowerCase();
  if (/(unsubscribe|view (this email )?in (your )?browser|manage (your )?(preferences|subscriptions)|email preferences|limited[- ]time|special offer|\b\d+% off\b|sale ends|shop now|buy now|order now|free trial|upgrade (now|to|your)|your (order|receipt|invoice|statement|account|subscription|plan|bill|payment|delivery|shipment|package|booking confirmation|ticket|reservation)|verification code|security alert|sign[- ]in (attempt|from)|new sign[- ]in|password reset|reset your password|confirm your (email|account|identity)|verify your|one[- ]time (code|password)|weekly digest|newsletter|webinar|invite a friend|referral|earn (money|cash|\$|€|£)|sign(ed)? up|preview is ready|check your calendar|your schedule for|appointment reminder|this is an automated|automated (message|email)|do not reply|you have \d+ (new )?messages?|account data|privacy policy|terms of service|cookie (policy|settings)|click here|learn more|read more|get started|try it free|join (us|now)|register now|book a demo|limited seats|exclusive|digest|weekly roundup|top stories|recommended for you|because you (bought|viewed|searched)|cart|wishlist|back in stock|price drop|flash sale|black friday|cyber monday|holiday (sale|cards|gift)|gift guide)/i.test(text)) return false;
  const enquiry = /(\b(i|i'm|i’m|we|we're|we’re|my|our)\b[^.!?\n]{0,50}\b(need|needs|want|wants|would like|'d like|’d like|wondering|looking for|interested in|hoping|trying to|book|schedule|order|get|fix|repair|install|replace|clean|help with|quote|estimate|enquiry|inquiry)|can you|could you|do you (do|offer|have|take|fix|cover|service|repair|install|clean|provide|handle)|are you (available|free|open|taking)|how much|what('s| is) (the |your )?(price|cost|charge|rate|fee)|availability|available (this|next|today|tomorrow|week|morning|afternoon)|appointment|booking|price list|call ?out|come (out|over|today|tomorrow|this week)|emergency|i'd like|i’d like)/i;
  return enquiry.test(text);
}

const BULK_SENDER_LOCAL_RE = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|notifications?|alerts?|news|newsletter|marketing|promo(tions?)?|updates?|billing|receipts?|orders?|system|automated|bounces?|digest|deals?|offers?|mailer|campaign|notify|notifier|robot|autoreply)/i;
const BULK_SENDER_DOMAIN_RE = /^(email|em|e|news|newsletter|marketing|mailer|mail|promo|promotions|notifications?|noreply|no-reply|alerts?|campaign|send|updates?|mailing)\./i;

/* True for newsletters, promotions, receipts, notifications and other automated/bulk mail.
 * These are NOT customer emails: Gmail sync skips them so they never clutter the Emails inbox with a fake draft.
 * Gmail review-notification emails are handled before this check, so reviews still arrive. */
function isBulkOrAutomatedEmail(rawMsg, parsed, ownerEmail) {
  if (!parsed) return false;
  const labels = rawMsg && Array.isArray(rawMsg.labelIds) ? rawMsg.labelIds : [];
  if (labels.some((l) => /^CATEGORY_(PROMOTIONS|SOCIAL|FORUMS|UPDATES)$/i.test(String(l)))) return true;
  const fromEmail = String(parsed.fromEmail || '').toLowerCase().trim();
  const at = fromEmail.lastIndexOf('@');
  const local = at > 0 ? fromEmail.slice(0, at) : '';
  const domain = at > 0 ? fromEmail.slice(at + 1) : '';
  if (ownerEmail && fromEmail && fromEmail === String(ownerEmail).toLowerCase().trim()) return true;
  if (parsed.bulk) return true;
  if (local && BULK_SENDER_LOCAL_RE.test(local)) return true;
  if (domain && BULK_SENDER_DOMAIN_RE.test(domain)) return true;
  const text = (String(parsed.subject || '') + '\n' + String(parsed.body || '')).toLowerCase();
  return /(unsubscribe|email preferences|manage (your )?(preferences|subscriptions)|view (this email )?in (your )?browser|this email was sent to|you (are )?receiv(ing|ed) this (email|because)|shop (their|our|the|now|new|today|great)|buy now|order now|limited[- ]time|special offer|\b\d+% off\b|sale ends|flash sale|free shipping|new arrivals|best ?sellers|trending now|deal of the day|weekly (digest|roundup)|newsletter|recommended for you|because you (bought|viewed|searched|liked)|exclusive (offer|deal|access)|giveaway|webinar|sign up (today|now)|book a demo|limited seats|back in stock|price drop|black friday|cyber monday|gift guide|gift ideas|this is an automated|automated (message|email)|do not reply|your schedule for|verification code|password reset|security alert|new sign[- ]in|account data|your (order|receipt|statement|bill|payment|subscription) (confirmation|is|has|was)|order (confirmation|shipped|delivered)|appointment reminder)/i.test(text);
}

const OCR_SCRIPT = path.join(__dirname, 'lib', 'ocr.ps1');
/* Cross-platform OCR: Windows uses the built-in OCR engine via PowerShell; Linux/macOS use Tesseract if installed. */
const TESSERACT = (() => {
  if (process.platform === 'win32') return false;
  try { execFileSync('tesseract', ['--version'], { stdio: 'ignore', timeout: 3000 }); return true; } catch (_) { return false; }
})();
function runOcr(buffer, ext) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(os.tmpdir(), 'lilanhq-ocr-' + crypto.randomBytes(6).toString('hex') + '.' + ext);
    const cleanup = () => { try { fs.unlinkSync(tmp); } catch (_) {} try { fs.unlinkSync(tmp + '.txt'); } catch (_) {} };
    if (process.platform !== 'win32') {
      if (!TESSERACT) return reject(Object.assign(new Error('Photo OCR is not available on this server (needs Windows or Tesseract). Paste the text instead.'), { status: 501 }));
      try { fs.writeFileSync(tmp, buffer); } catch (_) { return reject(Object.assign(new Error('Could not save the image for OCR.'), { status: 500 })); }
      execFile('tesseract', [tmp, tmp, '-l', 'eng'], { timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true }, (err) => {
        if (err) { cleanup(); return reject(Object.assign(new Error('Photo OCR failed: ' + String(err.message || 'unknown error').slice(0, 140)), { status: 500 })); }
        let text = '';
        try { text = fs.readFileSync(tmp + '.txt', 'utf8'); } catch (_) {}
        cleanup();
        resolve(String(text || '').replace(/\f/g, '\n').trim());
      });
      return;
    }
    try { fs.writeFileSync(tmp, buffer); } catch (_) { return reject(Object.assign(new Error('Could not save the image for OCR.'), { status: 500 })); }
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT, '-Path', tmp], { timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout) => {
      cleanup();
      if (err) return reject(Object.assign(new Error('Photo OCR failed: ' + String(err.message || 'unknown error').slice(0, 140)), { status: 500 }));
      let out = null;
      try { out = JSON.parse(String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop()); } catch (_) {}
      if (!out) return reject(Object.assign(new Error('Photo OCR returned no result.'), { status: 500 }));
      if (out.error) return reject(Object.assign(new Error(String(out.error).slice(0, 180)), { status: 422 }));
      resolve(String(out.text || ''));
    });
  });
}

function parseGoogleReviewEmail(parsed) {
  if (!parsed) return null;
  const from = String(parsed.fromEmail || '').toLowerCase();
  const subject = String(parsed.subject || '');
  const body = String(parsed.body || '');
  const text = (subject + '\n' + body).toLowerCase();
  const fromGoogle = /(^|@)([a-z0-9-]+\.)*(google|googlebusinessprofile|businessprofile)\.com$/i.test(from) || /businessprofile|googlebusiness/i.test(from);
  const looksReview = /(new review|review (was |has been )?(posted|left|received|added)|left (you |us )?a (new )?review|you (have|got) a new review|reviewed your business|received a new review|left a review)/i.test(text);
  if (!fromGoogle || !looksReview) return null;
  let rating = 0;
  const mStar = body.match(/(\d)\s*(?:\/\s*5\s*)?(?:out of 5\s*)?stars?\b/i) || body.match(/\b([1-5])\s*\/\s*5\b/) || subject.match(/(\d)\s*stars?/i);
  if (mStar) rating = Number(mStar[1]);
  if (!rating) { const stars = (body.match(/★/g) || []).length; if (stars >= 1 && stars <= 5) rating = stars; }
  if (!rating) { const sw = body.match(/\b(one|two|three|four|five)\s+star/i); if (sw) rating = { one: 1, two: 2, three: 3, four: 4, five: 5 }[sw[1].toLowerCase()]; }
  if (!rating || rating < 1 || rating > 5) rating = 5;
  let author = '';
  const mAuthor = body.match(/(?:new review from|review from|review by|reviewer[:\s]+|from)\s*[:\-]?\s*([A-Z][\w'’.-]+(?:\s+[A-Z][\w'’.-]+){0,2})/) || body.match(/([A-Z][\w'’.-]+(?:\s+[A-Z][\w'’.-]+){0,2})\s+(?:left|posted|wrote|gave|reviewed)/);
  if (mAuthor) author = mAuthor[1].trim();
  if (!author) author = 'Google reviewer';
  let reviewText = '';
  const mQuoted = body.match(/[“"]([^”"]{8,1200})[”"]/);
  if (mQuoted) reviewText = mQuoted[1];
  if (!reviewText) {
    const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const skip = /^(new review|review|from|reviewer|\d\s*stars?|★|\d\/5|google|view|reply|see|manage|you received|this email|unsubscribe)/i;
    reviewText = lines.filter((l) => l.length > 12 && !skip.test(l) && !/https?:\/\//i.test(l)).slice(0, 3).join(' ');
  }
  reviewText = reviewText.replace(/\s+/g, ' ').trim().slice(0, 1500);
  if (reviewText.length < 4) return null;
  return { author: author.slice(0, 60), rating, text: reviewText };
}

/* ---------- stats ---------- */

function reviewStats(reviews) {
  const pending = reviews.filter((r) => r.status === 'pending').length;
  const posted = reviews.filter((r) => r.status === 'posted').length;
  const skipped = reviews.filter((r) => r.status === 'skipped').length;
  const total = reviews.length;
  const avg = total ? Math.round((reviews.reduce((s, r) => s + (Number(r.rating) || 0), 0) / total) * 10) / 10 : 0;
  const aiCount = reviews.filter((r) => r.draftSource === 'ai').length;
  return { pending, posted, skipped, total, averageRating: avg, aiCount };
}

function emailStats(emails) {
  return {
    pending: emails.filter((e) => e.status === 'pending').length,
    sent: emails.filter((e) => e.status === 'sent').length,
    skipped: emails.filter((e) => e.status === 'skipped').length,
    complaints: emails.filter((e) => e.category === 'complaint').length,
    total: emails.length
  };
}

function leadStats(leads) {
  const open = leads.filter((l) => l.status !== 'archived');
  return {
    newCount: leads.filter((l) => l.status === 'new').length,
    contacted: leads.filter((l) => l.status === 'contacted').length,
    booked: leads.filter((l) => l.status === 'booked').length,
    hot: open.filter((l) => l.temperature === 'hot').length,
    total: leads.length
  };
}

function quoteStats(quotes, currency) {
  const cur = currency || 'EUR';
  return {
    draft: quotes.filter((q) => q.status === 'draft').length,
    sent: quotes.filter((q) => q.status === 'sent').length,
    accepted: quotes.filter((q) => q.status === 'accepted').length,
    declined: quotes.filter((q) => q.status === 'declined').length,
    currency: cur,
    // Only quotes in the configured currency are summed into the "Total quoted" figure.
    totalValue: round2(quotes.filter((q) => q.status !== 'declined' && (q.currency || 'EUR') === cur).reduce((s, q) => s + (Number(q.total) || 0), 0)),
    total: quotes.length
  };
}

function docStats(docs) {
  // Only EUR totals are summed into the EUR figure so mixed currencies are never added together.
  const money = docs.filter((d) => d.extracted && d.extracted.total !== null && d.extracted.total !== undefined && (d.extracted.currency || 'EUR') === 'EUR');
  return {
    total: docs.length,
    invoices: docs.filter((d) => d.extracted && d.extracted.docType === 'Invoice').length,
    receipts: docs.filter((d) => d.extracted && d.extracted.docType === 'Receipt').length,
    totalValue: round2(money.reduce((s, d) => s + (Number(d.extracted.total) || 0), 0))
  };
}

function createApp(opts) {
  const options = opts || {};
  const dataDirResolved = options.dataDir || process.env.DATA_DIR || path.join(__dirname, 'data');
  // Free hosts wipe the disk on sleep/redeploy: when STATE_GH_REPO + STATE_GH_TOKEN are set, every save is mirrored
  // to a private GitHub repo (and restored on boot) so the workspace survives. Demo stores never sync.
  const stateSync = stateSyncLib.makeSync(dataDirResolved);
  const mainStore = createStore(dataDirResolved, { onSave: stateSync.enabled ? function () { stateSync.schedulePush(); } : null });
  const storeCtx = new AsyncLocalStorage();
  const store = new Proxy({}, {
    get(_t, prop) {
      const ctx = storeCtx.getStore();
      const s = (ctx && ctx.store) || mainStore;
      const v = s[prop];
      return typeof v === 'function' ? v.bind(s) : v;
    }
  });
  const setupTokenEnv = String(process.env.SETUP_TOKEN || '').trim();
  const autoSetupToken = setupTokenEnv ? '' : crypto.randomBytes(16).toString('hex');
  if (autoSetupToken) console.log('[lilanhq] First-run setup token (needed to create the owner account from a hosted or proxied browser): ' + autoSetupToken);
  const setupToken = setupTokenEnv || autoSetupToken;
  function isDirectLocalRequest(req) {
    const ra = String((req.socket && req.socket.remoteAddress) || '');
    const local = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
    if (!local) return false;
    const h = req.headers || {};
    if (h['x-forwarded-for'] || h['x-forwarded-proto'] || h['x-forwarded-host'] || h['forwarded'] || h['cf-connecting-ip']) return false;
    return true;
  }
  function setupTokenRequired(req) {
    if (!setupToken) return false;
    if (setupTokenEnv) return true;
    return !isDirectLocalRequest(req);
  }
  /* Optional bootstrap from environment: on hosts with an ephemeral disk (or pre-provisioned deployments) this recreates
   * the owner account (and a starter trade workspace) on first boot so the login always works after a reset. */
  (function bootstrapFromEnv() {
    try {
      const bEmail = String(process.env.BOOTSTRAP_EMAIL || '').trim().toLowerCase();
      const bPassword = String(process.env.BOOTSTRAP_PASSWORD || '');
      const bName = String(process.env.BOOTSTRAP_NAME || 'Owner').trim().slice(0, 60) || 'Owner';
      const bPreset = String(process.env.BOOTSTRAP_PRESET || '').trim().toLowerCase();
      if (bEmail && bPassword && bPassword.length >= 8 && !store.getAuth().email) {
        const pw = authLib.hashPassword(bPassword);
        store.updateAuth({ email: bEmail, name: bName, salt: pw.salt, hash: pw.hash, sessionSecret: crypto.randomBytes(32).toString('hex'), sessionVersion: 1, createdAt: Date.now() });
        console.log('[lilanhq] Bootstrapped owner account from BOOTSTRAP_EMAIL (' + bEmail + ').');
      }
      if (bPreset && Object.prototype.hasOwnProperty.call(PRESETS, bPreset) && store.getSettings().onboardingDone === false) {
        store.applyPreset(PRESETS[bPreset], true);
        store.updateSettings({ onboardingDone: true, gmailAutoSync: false });
        console.log('[lilanhq] Applied bootstrap trade preset: ' + bPreset);
      }
    } catch (err) { console.log('[lilanhq] Bootstrap skipped: ' + (err && err.message)); }
  })();
  let demoStore = null;
  const demoDir = path.join(os.tmpdir(), 'lilanhq-demo-' + process.pid);
  const demoStores = new Map();
  const demoStoreTrade = new WeakMap();
  function dropDemoStore(sid) {
    demoStores.delete(sid);
    try { fs.rmSync(path.join(os.tmpdir(), 'lilanhq-demo-s-' + sid), { recursive: true, force: true }); } catch (_) {}
  }
  function resetDemoStore(target, tradeKey) {
    try {
      const s = target || demoStore || (demoStore = createStore(demoDir));
      const wanted = String(tradeKey || '').trim().toLowerCase();
      const key = Object.prototype.hasOwnProperty.call(PRESETS, wanted) ? wanted : (demoStoreTrade.get(s) || 'plumber');
      const preset = PRESETS[key] || PLUMBER;
      demoStoreTrade.set(s, key);
      s.applyPreset(preset, true);
      storeCtx.run({ store: s }, () => ensureDrafts());
      return s;
    } catch (_) { return target || demoStore; }
  }
  function demoStoreFor(sid) {
    if (!sid || !/^[a-f0-9]{8,32}$/.test(sid)) {
      if (!demoStore) resetDemoStore();
      return demoStore;
    }
    const now = Date.now();
    for (const [k, v] of demoStores) {
      if (now - v.last > 30 * 60 * 1000) dropDemoStore(k);
    }
    let entry = demoStores.get(sid);
    if (!entry) {
      if (demoStores.size >= 40) dropDemoStore(demoStores.keys().next().value);
      const s = createStore(path.join(os.tmpdir(), 'lilanhq-demo-s-' + sid));
      entry = { store: s, last: now };
      demoStores.set(sid, entry);
      resetDemoStore(s);
    }
    entry.last = now;
    return entry.store;
  }
  const envKey = String(process.env.REVIEW_AI_KEY || '').trim();
  if (envKey && !store.getSettings().aiKey) store.updateSettings({ aiKey: envKey });
  if (process.env.GMAIL_CLIENT_ID && !store.getGmail().clientId) {
    store.updateGmail({ clientId: process.env.GMAIL_CLIENT_ID, clientSecret: process.env.GMAIL_CLIENT_SECRET || '', redirectUri: process.env.GMAIL_REDIRECT_URI || '' });
  }
  if (process.env.TWILIO_ACCOUNT_SID && !store.getSms().accountSid) {
    store.updateSms({ accountSid: process.env.TWILIO_ACCOUNT_SID, authToken: process.env.TWILIO_AUTH_TOKEN || '', from: process.env.TWILIO_FROM || '', to: process.env.TWILIO_TO || '', enabled: true });
  }
  const loginAttempts = new Map();
  const ocrHits = new Map();
  const TRUST_PROXY = /^(1|true|yes)$/i.test(String(process.env.TRUST_PROXY || ''));
  function clientKey(req) {
    const sock = (req.socket && req.socket.remoteAddress) || 'unknown';
    const isLoop = sock === '127.0.0.1' || sock === '::1' || sock === '::ffff:127.0.0.1';
    if (TRUST_PROXY || isLoop) {
      const cf = req.headers['cf-connecting-ip'];
      if (cf && typeof cf === 'string') return cf.trim();
      const xff = req.headers['x-forwarded-for'];
      if (xff && typeof xff === 'string') return xff.split(',')[0].trim() || sock;
    }
    return sock;
  }
  function pruneRateMap(map, windowMs) {
    if (map.size <= 400) return;
    const now = Date.now();
    for (const [k, arr] of map) {
      if (!Array.isArray(arr) || !arr.some((t) => now - t < windowMs)) map.delete(k);
    }
  }
  function tooManyHits(map, key, max, windowMs) {
    const now = Date.now();
    pruneRateMap(map, windowMs);
    const hits = (map.get(key) || []).filter((t) => now - t < windowMs);
    if (hits.length >= max) { map.set(key, hits); return true; }
    hits.push(now);
    map.set(key, hits);
    return false;
  }

  function parseCookies(req) {
    const out = {};
    String(req.headers.cookie || '').split(';').forEach((part) => {
      const i = part.indexOf('=');
      if (i > 0) {
        const k = part.slice(0, i).trim();
        try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { out[k] = part.slice(i + 1).trim(); }
      }
    });
    return out;
  }
  function sessionCookie(req) { return parseCookies(req)['lhq_session'] || ''; }
  function userById(sub) {
    if (sub === 'owner' || !sub) {
      const a = store.getAuth();
      if (!a.email) return null;
      return { id: 'owner', name: a.name || '', email: a.email, role: 'owner', salt: a.salt, hash: a.hash, sessionVersion: a.sessionVersion || 1, active: true };
    }
    const st = store.getStaff().find((x) => x.id === sub);
    if (!st) return null;
    return { id: st.id, name: st.name || '', email: st.email, role: st.role === 'manager' ? 'manager' : 'staff', salt: st.salt, hash: st.hash, sessionVersion: st.sessionVersion || 1, active: st.active !== false };
  }
  function findUserByEmail(email) {
    const e = String(email || '').toLowerCase().trim();
    const a = store.getAuth();
    if (a.email && a.email.toLowerCase() === e) return userById('owner');
    const st = store.getStaff().find((x) => String(x.email || '').toLowerCase() === e && x.active !== false);
    return st ? userById(st.id) : null;
  }
  function currentAuth(req) {
    const a = store.getAuth();
    if (!a.email) return { hasAccount: false, authed: false, email: '', name: '', role: '', id: '' };
    const s = authLib.verifySession(sessionCookie(req), a.sessionSecret || '');
    if (!s || Number(s.exp) <= Date.now()) return { hasAccount: true, authed: false, email: '', name: '', role: '', id: '' };
    const u = userById(s.sub || 'owner');
    if (!u || !u.active || s.v !== u.sessionVersion) return { hasAccount: true, authed: false, email: '', name: '', role: '', id: '' };
    return { hasAccount: true, authed: true, email: u.email, name: u.name, role: u.role, id: u.id };
  }
  function setSessionCookie(res, user, req) {
    const a = store.getAuth();
    const token = authLib.signSession({ sub: user.id || 'owner', v: user.sessionVersion || 1, exp: Date.now() + 30 * 86400000 }, a.sessionSecret);
    const secure = String(req.headers['x-forwarded-proto'] || '') === 'https' ? '; Secure' : '';
    res.setHeader('set-cookie', 'lhq_session=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (30 * 86400) + secure);
  }
  function bumpUserSession(user) {
    if (!user) return null;
    if (user.id === 'owner') { const a = store.getAuth(); store.updateAuth({ sessionVersion: (a.sessionVersion || 1) + 1 }); return userById('owner'); }
    const staff = store.getStaff();
    const idx = staff.findIndex((x) => x.id === user.id);
    if (idx === -1) return null;
    staff[idx].sessionVersion = (staff[idx].sessionVersion || 1) + 1;
    store.persist();
    return userById(user.id);
  }
  function staffPublic(s) {
    return { id: s.id, name: s.name, email: s.email, role: s.role === 'manager' ? 'manager' : 'staff', active: s.active !== false, createdAt: s.createdAt || 0 };
  }
  function clearSessionCookie(res) {
    res.setHeader('set-cookie', 'lhq_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  }

  function pushKeys() {
    const p = store.getPush();
    if (p.publicKey && p.privateKey) return { publicKey: p.publicKey, privateKey: p.privateKey };
    const k = webpushLib.generateVapidKeys();
    store.updatePush({ publicKey: k.publicKey, privateKey: k.privateKey });
    return k;
  }
  function smsStatus() {
    const s = store.getSms();
    return {
      configured: Boolean(s.accountSid && s.authToken && s.from && s.to),
      canText: Boolean(s.accountSid && s.authToken && s.from),
      enabled: Boolean(s.enabled), from: s.from || '', to: s.to || '',
      autoTextBack: s.autoTextBack !== false,
      forwardTo: s.forwardTo || '',
      missedText: s.missedText || '',
      ringSeconds: Number(s.ringSeconds) || 18,
      cooldownHours: Number(s.cooldownHours) || 24,
      voiceReady: Boolean(s.accountSid && s.authToken && s.from && s.autoTextBack !== false),
      lastError: s.lastError || '', lastSentAt: s.lastSentAt || 0
    };
  }
  function channelsStatus() {
    const w = store.getWhatsapp();
    const p = store.getPush();
    return { whatsappVerifyToken: w.verifyToken || '', whatsappConfigured: Boolean(w.appSecret), pushDevices: Array.isArray(p.subscriptions) ? p.subscriptions.length : 0 };
  }
  function gcalStatus() {
    const gc = store.getGcal();
    const gm = store.getGmail();
    const connected = Boolean(gc.tokens && gc.tokens.refreshToken);
    return { configured: Boolean(gm.clientId && gm.clientSecret), connected, email: connected ? (gc.tokens.email || '') : '', lastSyncAt: gc.lastSyncAt || null, lastError: gc.lastError || '' };
  }
  async function gcalAccessToken() {
    const gc = store.getGcal();
    const gm = store.getGmail();
    if (!gc.tokens || !gc.tokens.refreshToken) throw Object.assign(new Error('Google Calendar is not connected.'), { status: 400 });
    const refreshToken = gc.tokens.refreshToken;
    let r;
    try { r = await gmailLib.ensureAccessToken({ clientId: gm.clientId, clientSecret: gm.clientSecret, tokens: gc.tokens }, fetch); }
    catch (err) {
      const cur = store.getGcal();
      if (err && err.code === 'invalid_grant' && cur.tokens && cur.tokens.refreshToken === refreshToken) store.updateGcal({ tokens: null, lastError: 'Google Calendar session expired - reconnect it.' });
      throw err;
    }
    const cur = store.getGcal();
    if (!cur.tokens || cur.tokens.refreshToken !== refreshToken) throw Object.assign(new Error('Google Calendar is not connected.'), { status: 400 });
    if (r.refreshed) store.updateGcal({ tokens: Object.assign({}, cur.tokens, { accessToken: r.accessToken, expiresAt: r.expiresAt }) });
    return r.accessToken;
  }
  async function pushBookingToGoogle(lead) {
    const gc = store.getGcal();
    if (!lead || !lead.booking || lead.booking.googleEventId) return null;
    if (!gc.tokens || !gc.tokens.refreshToken) return null;
    try {
      const accessToken = await gcalAccessToken();
      const ev = await gcalLib.insertEvent(accessToken, gc.calendarId || 'primary', gcalLib.toGoogleEvent(lead, store.getSettings()), fetch);
      if (ev && ev.id) {
        const fresh = store.getItem('leads', lead.id);
        if (fresh && fresh.booking) store.updateItem('leads', lead.id, { booking: Object.assign({}, fresh.booking, { googleEventId: ev.id }) });
      }
      store.updateGcal({ lastError: '' });
      return ev && ev.id;
    } catch (err) {
      store.updateGcal({ lastError: String(err.message || 'Google Calendar sync failed').slice(0, 160) });
      return null;
    }
  }
  async function syncGcal() {
    const gc = store.getGcal();
    if (!gc.tokens || !gc.tokens.refreshToken) throw Object.assign(new Error('Google Calendar is not connected.'), { status: 400 });
    let pushed = 0;
    for (const l of store.getCollection('leads').slice()) {
      if (l.booking && l.booking.start && !l.booking.googleEventId) {
        const id = await pushBookingToGoogle(l);
        if (id) pushed++;
      }
    }
    store.updateGcal({ lastSyncAt: Date.now() });
    return { pushed };
  }
  function gbpStatus() {
    const g = store.getGbp();
    const gm = store.getGmail();
    const connected = Boolean(g.tokens && g.tokens.refreshToken);
    return { configured: Boolean(gm.clientId && gm.clientSecret), connected, email: connected ? (g.tokens.email || '') : '', accountName: g.accountName || '', locationName: g.locationName || '', lastSyncAt: g.lastSyncAt || null, lastError: g.lastError || '' };
  }
  async function gbpAccessToken() {
    const g = store.getGbp();
    const gm = store.getGmail();
    if (!g.tokens || !g.tokens.refreshToken) throw Object.assign(new Error('Google Business Profile is not connected.'), { status: 400 });
    const refreshToken = g.tokens.refreshToken;
    let r;
    try { r = await gmailLib.ensureAccessToken({ clientId: gm.clientId, clientSecret: gm.clientSecret, tokens: g.tokens }, fetch); }
    catch (err) {
      const cur = store.getGbp();
      if (err && err.code === 'invalid_grant' && cur.tokens && cur.tokens.refreshToken === refreshToken) store.updateGbp({ tokens: null, lastError: 'Google Business Profile session expired - reconnect it.' });
      throw err;
    }
    const cur = store.getGbp();
    if (!cur.tokens || cur.tokens.refreshToken !== refreshToken) throw Object.assign(new Error('Google Business Profile is not connected.'), { status: 400 });
    if (r.refreshed) store.updateGbp({ tokens: Object.assign({}, cur.tokens, { accessToken: r.accessToken, expiresAt: r.expiresAt }) });
    return r.accessToken;
  }
  async function syncGbp() {
    const g = store.getGbp();
    if (!g.tokens || !g.tokens.refreshToken) throw Object.assign(new Error('Google Business Profile is not connected.'), { status: 400 });
    try {
      const accessToken = await gbpAccessToken();
      let accountName = g.accountName;
      let locationName = g.locationName;
      if (!accountName || !locationName) {
        const accounts = await gbpLib.listAccounts(accessToken, fetch);
        if (!accounts.length) throw new Error('No Google Business Profile accounts found for this Google account.');
        accountName = accounts[0].name;
        const locs = await gbpLib.listLocations(accessToken, accountName, fetch);
        if (!locs.length) throw new Error('No business locations found in this Google Business Profile account.');
        locationName = locs[0].name;
        store.updateGbp({ accountName, locationName });
      }
      const reviews = await gbpLib.listReviews(accessToken, locationName, fetch);
      let imported = 0;
      for (const gr of reviews) {
        const mapped = gbpLib.mapGoogleReview(gr);
        if (!mapped.googleReviewId) continue;
        const existing = store.getCollection('reviews').find((r) => r.googleReviewId === mapped.googleReviewId);
        if (existing) {
          if (mapped.replyText && !existing.googleReplyPosted) store.updateReview(existing.id, { googleReplyPosted: true });
          continue;
        }
        const rev = store.addReview({ author: mapped.author, rating: mapped.rating, text: mapped.text, source: 'Google' });
        const dr = await draftReply(rev, store.getSettings());
        const upd = store.updateReview(rev.id, { draft: dr.draft, draftSource: dr.source, draftNote: dr.note, googleReviewId: mapped.googleReviewId, googleReviewName: gr.name || (locationName + '/reviews/' + mapped.googleReviewId) });
        notify({ module: 'reviews', type: 'new_review', itemId: upd.id, title: 'New review from ' + upd.author + ' (' + upd.rating + '\u2605)', body: upd.text.slice(0, 120) });
        imported++;
      }
      store.updateGbp({ lastSyncAt: Date.now(), lastError: '' });
      return { imported, total: reviews.length };
    } catch (err) {
      store.updateGbp({ lastError: String(err.message || 'Sync failed').slice(0, 180) });
      throw err;
    }
  }
  function webhookStatus() {
    const w = store.getWebhook();
    return { configured: Boolean(w.url), enabled: Boolean(w.enabled), url: w.url || '', lastError: w.lastError || '', lastSentAt: w.lastSentAt || 0 };
  }
  async function sendWebhook(payload) {
    const w = store.getWebhook();
    if (!w.url) return { ok: false, error: 'No webhook URL saved.' };
    try {
      await netLib.assertPublicHttpUrl(w.url);
    } catch (err) {
      const msg = String(err.message || 'Webhook URL is blocked.').slice(0, 160);
      store.updateWebhook({ lastError: msg });
      return { ok: false, error: msg };
    }
    try {
      const res = await fetch(w.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'LilanHQ-Webhook/1.0' },
        body: JSON.stringify(payload || {}),
        redirect: 'error',
        signal: AbortSignal.timeout(6000)
      });
      if (!res.ok) {
        store.updateWebhook({ lastError: 'Webhook HTTP ' + res.status });
        return { ok: false, error: 'HTTP ' + res.status };
      }
      store.updateWebhook({ lastSentAt: Date.now(), lastError: '' });
      return { ok: true };
    } catch (err) {
      const msg = String(err.message || 'Webhook failed').slice(0, 160);
      store.updateWebhook({ lastError: msg });
      return { ok: false, error: msg };
    }
  }
  async function sendTwilioSms(to, text) {
    const s = store.getSms();
    if (!s.accountSid || !s.authToken || !s.from) return { ok: false, error: 'Twilio is not configured (Account SID, auth token and from number are needed).' };
    const dest = String(to || '').trim();
    if (dest.replace(/[^\d]/g, '').length < 7) return { ok: false, error: 'That contact is not a usable phone number.' };
    const base = String(process.env.TWILIO_API_BASE || 'https://api.twilio.com').replace(/\/+$/, '');
    try {
      const body = new URLSearchParams({ To: dest, From: s.from, Body: String(text || '').slice(0, 320) });
      const res = await fetch(base + '/2010-04-01/Accounts/' + encodeURIComponent(s.accountSid) + '/Messages.json', {
        method: 'POST',
        headers: { authorization: 'Basic ' + Buffer.from(s.accountSid + ':' + s.authToken).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      const txt = await res.text();
      let j = null;
      try { j = JSON.parse(txt); } catch (_) {}
      if (!res.ok) {
        const msg = (j && j.message) || ('Twilio error HTTP ' + res.status);
        store.updateSms({ lastError: String(msg).slice(0, 160) });
        return { ok: false, error: msg };
      }
      store.updateSms({ lastSentAt: Date.now(), lastError: '' });
      return { ok: true, sid: j && j.sid };
    } catch (err) {
      const msg = String(err.message || 'SMS failed').slice(0, 160);
      store.updateSms({ lastError: msg });
      return { ok: false, error: msg };
    }
  }
  function usableCallerPhone(raw) {
    const s = String(raw || '').trim();
    if (!s || /^(anonymous|private|restricted|unavailable|unknown|blocked)$/i.test(s)) return '';
    const digits = s.replace(/[^\d]/g, '');
    if (digits.length < 7 || digits.length > 15) return '';
    return s.charAt(0) === '+' ? '+' + digits : s;
  }
  function missedTextFor(s) {
    const tpl = String(s.missedText || '').trim() || 'Hi, sorry we missed your call! How can we help? Reply here and we will get right back to you. - {signature}';
    const settings = store.getSettings();
    return tpl
      .replace(/\{signature\}/g, settings.signature || settings.businessName || '')
      .replace(/\{business\}/g, settings.businessName || '')
      .replace(/\{phone\}/g, settings.phone || '')
      .replace(/\s+/g, ' ').trim().slice(0, 320);
  }
  /* Automatic missed-call text-back: called when a call to the business's Twilio number rings out or is declined.
   * Texts the caller within seconds, logs the lead as contacted, and never double-texts the same caller inside the cooldown. */
  async function handleMissedCallAuto(rawFrom, callSid, reason) {
    const caller = usableCallerPhone(rawFrom);
    if (!caller) return { ok: false, skipped: 'caller' };
    const sid = String(callSid || '').trim();
    const leads = store.getCollection('leads');
    if (sid && leads.some((l) => l.voiceCallSid === sid)) return { ok: false, skipped: 'duplicate' };
    const digits = caller.replace(/[^\d]/g, '');
    const smsCfg = store.getSms();
    const cooldownMs = Math.max(1, Math.min(72, Number(smsCfg.cooldownHours) || 24)) * 3600000;
    const cutoff = Date.now() - cooldownMs;
    if (leads.some((l) => /^Missed call/i.test(String(l.source || '')) && String(l.contact || '').replace(/[^\d]/g, '') === digits && (l.createdAt || 0) > cutoff)) {
      return { ok: false, skipped: 'cooldown' };
    }
    const text = missedTextFor(smsCfg);
    const sent = await sendTwilioSms(caller, text);
    const lead = await addLeadRecord({
      name: 'Missed caller ' + caller.slice(-4),
      contact: caller,
      source: 'Missed call (auto)',
      message: 'Missed call from ' + caller + (reason ? ' (' + reason + ')' : '') + ' - automatic text-back ' + (sent.ok ? 'sent within seconds.' : ('failed' + (sent.error ? ': ' + sent.error : ''))),
      createdAt: Date.now()
    });
    const patch = { voiceCallSid: sid, draft: text, draftSource: 'template', draftNote: 'Automatic missed-call text-back', temperature: 'hot' };
    if (sent.ok) { patch.status = 'contacted'; patch.contactedAt = Date.now(); patch.sentVia = 'sms'; }
    const updated = store.updateItem('leads', lead.id, patch);
    store.addActivity({ module: 'leads', type: sent.ok ? 'lead_sms' : 'missed_call_auto_failed', itemId: lead.id, who: updated.name, reply: text, via: sent.ok ? 'twilio' : 'failed' });
    return { ok: sent.ok, leadId: lead.id, error: sent.ok ? '' : sent.error };
  }
  async function sendSms(text) {
    const s = store.getSms();
    if (!s.accountSid || !s.authToken || !s.from || !s.to) return { ok: false, error: 'SMS is not configured.' };
    return sendTwilioSms(s.to, text);
  }
  async function pushToAll(payload) {
    const p = store.getPush();
    const subs = Array.isArray(p.subscriptions) ? p.subscriptions.slice() : [];
    if (!subs.length || !p.publicKey || !p.privateKey) return { sent: 0, removed: 0 };
    let sent = 0; let removed = 0;
    const keep = [];
    for (const sub of subs) {
      const r = await webpushLib.sendPush(sub, payload, { publicKey: p.publicKey, privateKey: p.privateKey }, fetch);
      if (r.ok) { sent++; keep.push(sub); }
      else if (r.status === 404 || r.status === 410) { removed++; }
      else keep.push(sub);
    }
    if (removed) store.updatePush({ subscriptions: keep });
    return { sent, removed };
  }
  function bookedStarts() {
    const out = [];
    for (const l of store.getCollection('leads')) {
      if (l.booking && l.booking.start && l.status !== 'cold' && l.status !== 'archived') out.push(l.booking.start);
    }
    return out;
  }

  function gmailStatus() {
    const g = store.getGmail();
    const connected = Boolean(g.tokens && g.tokens.refreshToken);
    return {
      configured: Boolean(g.clientId && g.clientSecret),
      connected,
      email: connected ? (g.tokens.email || '') : '',
      lastSyncAt: g.lastSyncAt || null,
      lastError: g.lastError || '',
      redirectUri: g.redirectUri || '',
      pollMinutes: GMAIL_POLL_MINUTES
    };
  }

  let syncInFlight = null;
  const sendingIds = new Set();
  const intakeHits = new Map();
  const sseClients = new Set();

  function broadcast(event, data) {
    const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data || {}) + '\n\n';
    for (const client of sseClients) {
      try { client.write(payload); } catch (_) {}
    }
  }

  function notify(data) {
    const n = store.addNotification(data);
    broadcast('notification', { id: n.id, module: n.module, type: n.type, itemId: n.itemId, title: n.title, body: n.body, at: n.at });
    if (store.getSms().enabled && (data.type === 'new_lead' || data.type === 'lead_booked')) {
      sendSms((data.title || 'LilanHQ') + ' - ' + String(data.body || '').slice(0, 140)).catch(function () {});
    }
    pushToAll({ title: data.title || 'LilanHQ', body: data.body || '', module: data.module || 'today', itemId: data.itemId || '', tag: n.id, url: '/app#' + (data.module || 'today') }).catch(function () {});
    const wh = store.getWebhook();
    if (wh.enabled && wh.url) sendWebhook({ event: data.type || 'notification', title: data.title || '', body: data.body || '', module: data.module || '', itemId: data.itemId || '', at: n.at }).catch(function () {});
    return n;
  }

  async function gmailAccessToken() {
    const g = store.getGmail();
    if (!g.tokens || !g.tokens.refreshToken) throw Object.assign(new Error('Gmail is not connected.'), { status: 400 });
    const refreshToken = g.tokens.refreshToken;
    let r;
    try {
      r = await gmailLib.ensureAccessToken(g, fetch);
    } catch (err) {
      const cur = store.getGmail();
      if (err && err.code === 'invalid_grant' && cur.tokens && cur.tokens.refreshToken === refreshToken) {
        store.updateGmail({ tokens: null, lastError: 'Gmail session expired - reconnect Gmail.' });
      }
      throw err;
    }
    const cur = store.getGmail();
    if (!cur.tokens || cur.tokens.refreshToken !== refreshToken) throw Object.assign(new Error('Gmail is not connected.'), { status: 400 });
    if (r.refreshed) {
      const tokens = Object.assign({}, cur.tokens, { accessToken: r.accessToken, expiresAt: r.expiresAt });
      store.updateGmail({ tokens });
    }
    return r.accessToken;
  }

  async function markGmailRead(email) {
    if (!email || !email.gmailMessageId) return;
    const g = store.getGmail();
    if (!g.tokens || !g.tokens.refreshToken) return;
    try {
      const accessToken = await gmailAccessToken();
      await gmailLib.markRead(accessToken, email.gmailMessageId, fetch);
    } catch (_) {}
  }

  async function addLeadRecord(data) {
    const isBooking = !!data.booking;
    const lead = store.addItem('leads', {
      // eslint-disable-next-line no-undef
      id: newId('l'), name: data.name, contact: data.contact, source: data.source || 'Website form', message: data.message,
      createdAt: data.createdAt || Date.now(), status: isBooking ? 'booked' : 'new', temperature: isBooking ? 'hot' : '',
      booking: data.booking || null, bookedAt: isBooking ? Date.now() : null,
      draft: '', draftSource: '', draftNote: '', contactedAt: null,
      followUpDraft: '', followUpSource: '', followUpNote: '', followUpSent: false, followUpSentAt: null,
      gmailMessageId: data.gmailMessageId || '', gmailThreadId: data.gmailThreadId || '', gmailMessageIdHeader: data.gmailMessageIdHeader || '', gmailSubject: data.gmailSubject || '',
      whatsappMessageId: data.whatsappMessageId || '', metaMessageId: data.metaMessageId || ''
    });
    const result = await draftLeadReply(lead, store.getSettings());
    const patch = { temperature: isBooking ? 'hot' : result.temperature, draft: result.draft, draftSource: result.source, draftNote: result.note };
    const updated = store.updateItem('leads', lead.id, patch);
    if (isBooking) {
      notify({ module: 'leads', type: 'lead_booked', itemId: updated.id, title: 'New booking: ' + updated.name + ' - ' + data.booking.label, body: (data.booking.service || 'Appointment') + ' with ' + updated.name + ' (' + updated.contact + ')' });
      pushBookingToGoogle(updated).catch(function () {});
    } else {
      notify({ module: 'leads', type: 'new_lead', itemId: updated.id, title: 'New ' + updated.temperature + ' lead: ' + updated.name, body: updated.message.slice(0, 120) });
    }
    return updated;
  }

  async function syncGmail() {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      const g = store.getGmail();
      if (!g.tokens || !g.tokens.refreshToken) throw Object.assign(new Error('Gmail is not connected.'), { status: 400 });
      const refreshToken = g.tokens.refreshToken;
      try {
        const accessToken = await gmailAccessToken();
        const gcur = store.getGmail();
        if (gcur.tokens && gcur.tokens.refreshToken === refreshToken && !gcur.tokens.email) {
          try {
            const em = await gmailLib.getProfileEmail(accessToken, fetch);
            const now = store.getGmail();
            if (em && now.tokens && now.tokens.refreshToken === refreshToken) store.updateGmail({ tokens: Object.assign({}, now.tokens, { email: em }) });
          } catch (_) {}
        }
        const known = new Set(store.getCollection('emails').map((e) => e.gmailMessageId).concat(store.getCollection('leads').map((l) => l.gmailMessageId)).concat(store.getCollection('gmailIgnored') || []).filter(Boolean));
        const fresh = [];
        let pageToken = '';
        let pages = 0;
        let listed = 0;
        while (fresh.length < 8 && pages < 5) {
          const page = await gmailLib.listUnreadMessages(accessToken, fetch, 100, pageToken);
          listed += page.ids.length;
          for (const mid of page.ids) {
            if (!known.has(mid) && !fresh.includes(mid)) {
              fresh.push(mid);
              if (fresh.length >= 8) break;
            }
          }
          pages++;
          pageToken = page.nextPageToken || '';
          if (!pageToken) break;
        }
        let imported = 0;
        let importedLeads = 0;
        let skipped = 0;
        let failed = 0;
        const ownerEmail = (gcur.tokens && gcur.tokens.email) || '';
        for (const mid of fresh) {
          let msg;
          try { msg = await gmailLib.getMessage(accessToken, mid, fetch); } catch (_) { failed++; continue; }
          if (store.getCollection('emails').some((e) => e.gmailMessageId === mid) || store.getCollection('leads').some((l) => l.gmailMessageId === mid)) continue;
          const parsed = gmailLib.messageToEmail(msg);
          if (!parsed.gmailMessageId) parsed.gmailMessageId = mid;
          const gReview = parseGoogleReviewEmail(parsed);
          if (gReview) {
            const rev = store.addReview({ author: gReview.author, rating: gReview.rating, text: gReview.text, source: 'Google' });
            const dr = await draftReply(rev, store.getSettings());
            const upd = store.updateReview(rev.id, { draft: dr.draft, draftSource: dr.source, draftNote: dr.note, gmailMessageId: parsed.gmailMessageId });
            notify({ module: 'reviews', type: 'new_review', itemId: upd.id, title: 'New review from ' + upd.author + ' (' + upd.rating + '\u2605)', body: upd.text.slice(0, 120) });
            imported++;
            continue;
          }
          // Newsletters, promotions, receipts, automated notifications: not customer emails.
          // Skip them silently and remember the id so they are never fetched again on every sync.
          if (isBulkOrAutomatedEmail(msg, parsed, ownerEmail)) {
            const ignored = store.getCollection('gmailIgnored') || [];
            if (!ignored.includes(mid)) { ignored.unshift(mid); if (ignored.length > 1000) ignored.length = 1000; store.persist(); }
            skipped++;
            continue;
          }
          const result = await draftEmailReply({ fromName: parsed.fromName, fromEmail: parsed.fromEmail, subject: parsed.subject, body: parsed.body }, store.getSettings());
          const asLead = store.getSettings().gmailLeads !== false && looksLikeLeadEmail(parsed, ownerEmail);
          if (asLead) {
            if (!parsed.fromEmail || !EMAIL_RE.test(parsed.fromEmail)) {
              // No usable reply address - keep it as an email record instead of a lead.
            } else {
              await addLeadRecord({
                name: parsed.fromName, contact: parsed.fromEmail, source: 'Gmail', message: parsed.body,
                createdAt: parsed.receivedAt || Date.now(), gmailMessageId: parsed.gmailMessageId, gmailThreadId: parsed.gmailThreadId,
                gmailMessageIdHeader: parsed.gmailMessageIdHeader, gmailSubject: parsed.subject
              });
              imported++;
              importedLeads++;
              continue;
            }
          }
          const email = store.addItem('emails', {
            id: newId('e'), fromName: parsed.fromName, fromEmail: parsed.fromEmail, subject: parsed.subject, body: parsed.body,
            receivedAt: parsed.receivedAt, category: '', status: 'pending', draft: '', draftSource: '', draftNote: '',
            source: 'Gmail', gmailMessageId: parsed.gmailMessageId, gmailThreadId: parsed.gmailThreadId, gmailMessageIdHeader: parsed.gmailMessageIdHeader
          });
          store.updateItem('emails', email.id, { category: result.category, draft: result.draft, draftSource: result.source, draftNote: result.note });
          // Non-lead Gmail emails (newsletters, receipts, complaints, general mail) are imported quietly:
          // no notification, SMS, push or webhook - only real leads/bookings/reviews ping you.
          imported++;
        }
        store.updateGmail({ lastSyncAt: Date.now(), lastError: failed ? (failed + ' email' + (failed === 1 ? '' : 's') + ' could not be fetched from Gmail.') : '' });
        return { imported, importedLeads, skipped, checked: listed, failed };
      } catch (err) {
        const cur = store.getGmail();
        if (cur.tokens && cur.tokens.refreshToken === refreshToken) store.updateGmail({ lastError: String(err.message || 'Sync failed').slice(0, 180) });
        throw err;
      }
    })().finally(() => { syncInFlight = null; });
    return syncInFlight;
  }

  async function completeGmailOAuth(params, baseUrl) {
    const g = store.getGmail();
    const fail = (message) => { store.updateGmail({ oauthState: '', oauthStateAt: 0 }); return { ok: false, message }; };
    const error = params.get('error');
    if (error) return fail('Google returned: ' + error);
    const code = params.get('code') || '';
    const state = params.get('state') || '';
    if (!code) return fail('Missing authorization code.');
    if (!g.oauthState || state !== g.oauthState || (Date.now() - (g.oauthStateAt || 0)) > 15 * 60 * 1000) {
      return fail('Sign-in expired or state did not match. Please click Connect Gmail again.');
    }
    const redirectUri = /^https:\/\//i.test(String(baseUrl || '')) ? (baseUrl + '/api/connect/gmail/callback') : (g.redirectUri || (baseUrl + '/api/connect/gmail/callback'));
    try {
      const tok = await gmailLib.exchangeCode({ clientId: g.clientId, clientSecret: g.clientSecret, redirectUri, code, fetchImpl: fetch });
      const accessToken = tok.access_token;
      const refreshToken = tok.refresh_token || (g.tokens && g.tokens.refreshToken) || '';
      const expiresAt = Date.now() + (Number(tok.expires_in) || 3600) * 1000;
      let email = '';
      try { email = await gmailLib.getProfileEmail(accessToken, fetch); } catch (_) {}
      store.updateGmail({ tokens: { accessToken, refreshToken, expiresAt, email, scope: tok.scope || '' }, oauthState: '', oauthStateAt: 0, lastError: '' });
      return { ok: true, email: email || 'your Gmail' };
    } catch (err) {
      store.updateGmail({ lastError: String(err.message || 'OAuth failed').slice(0, 180), oauthState: '', oauthStateAt: 0 });
      return { ok: false, message: err.message || 'Gmail sign-in failed.' };
    }
  }

  async function completeGcalOAuth(params, baseUrl) {
    const gc = store.getGcal();
    const gm = store.getGmail();
    const fail = (message) => { store.updateGcal({ oauthState: '', oauthStateAt: 0 }); return { ok: false, message, service: 'gcal' }; };
    const error = params.get('error');
    if (error) return fail('Google returned: ' + error);
    const code = params.get('code') || '';
    const state = params.get('state') || '';
    if (!code) return fail('Missing authorization code.');
    if (!gc.oauthState || state !== gc.oauthState || (Date.now() - (gc.oauthStateAt || 0)) > 15 * 60 * 1000) {
      return fail('Sign-in expired or state did not match. Please click Connect Google Calendar again.');
    }
    const redirectUri = /^https:\/\//i.test(String(baseUrl || '')) ? (baseUrl + '/api/connect/gmail/callback') : (gm.redirectUri || (baseUrl + '/api/connect/gmail/callback'));
    try {
      const tok = await gmailLib.exchangeCode({ clientId: gm.clientId, clientSecret: gm.clientSecret, redirectUri, code, fetchImpl: fetch });
      const accessToken = tok.access_token;
      const refreshToken = tok.refresh_token || (gc.tokens && gc.tokens.refreshToken) || '';
      const expiresAt = Date.now() + (Number(tok.expires_in) || 3600) * 1000;
      let email = '';
      try { email = await gmailLib.getProfileEmail(accessToken, fetch); } catch (_) {}
      store.updateGcal({ tokens: { accessToken, refreshToken, expiresAt, email, scope: tok.scope || '' }, oauthState: '', oauthStateAt: 0, lastError: '' });
      try { await syncGcal(); } catch (_) {}
      return { ok: true, email: email || 'your Google account', service: 'gcal' };
    } catch (err) {
      store.updateGcal({ lastError: String(err.message || 'OAuth failed').slice(0, 180), oauthState: '', oauthStateAt: 0 });
      return { ok: false, message: err.message || 'Google Calendar sign-in failed.', service: 'gcal' };
    }
  }

  async function completeGbpOAuth(params, baseUrl) {
    const gb = store.getGbp();
    const gm = store.getGmail();
    const fail = (message) => { store.updateGbp({ oauthState: '', oauthStateAt: 0 }); return { ok: false, message, service: 'gbp' }; };
    const error = params.get('error');
    if (error) return fail('Google returned: ' + error);
    const code = params.get('code') || '';
    const state = params.get('state') || '';
    if (!code) return fail('Missing authorization code.');
    if (!gb.oauthState || state !== gb.oauthState || (Date.now() - (gb.oauthStateAt || 0)) > 15 * 60 * 1000) return fail('Sign-in expired or state did not match. Please click Connect Google Business Profile again.');
    const redirectUri = /^https:\/\//i.test(String(baseUrl || '')) ? (baseUrl + '/api/connect/gmail/callback') : (gm.redirectUri || (baseUrl + '/api/connect/gmail/callback'));
    try {
      const tok = await gmailLib.exchangeCode({ clientId: gm.clientId, clientSecret: gm.clientSecret, redirectUri, code, fetchImpl: fetch });
      const accessToken = tok.access_token;
      const refreshToken = tok.refresh_token || (gb.tokens && gb.tokens.refreshToken) || '';
      const expiresAt = Date.now() + (Number(tok.expires_in) || 3600) * 1000;
      let email = '';
      try { email = await gmailLib.getProfileEmail(accessToken, fetch); } catch (_) {}
      store.updateGbp({ tokens: { accessToken, refreshToken, expiresAt, email, scope: tok.scope || '' }, oauthState: '', oauthStateAt: 0, lastError: '', accountName: '', locationName: '' });
      try { await syncGbp(); } catch (_) {}
      return { ok: true, email: email || 'your Google account', service: 'gbp' };
    } catch (err) {
      store.updateGbp({ lastError: String(err.message || 'OAuth failed').slice(0, 180), oauthState: '', oauthStateAt: 0 });
      return { ok: false, message: err.message || 'Google Business Profile sign-in failed.', service: 'gbp' };
    }
  }

  async function completeGoogleOAuth(params, baseUrl) {
    const state = params.get('state') || '';
    const gc = store.getGcal();
    if (gc.oauthState && state === gc.oauthState) return completeGcalOAuth(params, baseUrl);
    const gb = store.getGbp();
    if (gb.oauthState && state === gb.oauthState) return completeGbpOAuth(params, baseUrl);
    return completeGmailOAuth(params, baseUrl);
  }

  function oauthResultHtml(ok, message, email, backUrl) {
    const title = ok ? 'Gmail connected' : 'Gmail connection failed';
    const href = escHtml((backUrl || '') + '/app#emails');
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + '</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#f4f3ef;color:#0b1322;display:grid;place-items:center;min-height:100vh}.card{max-width:420px;background:#fff;border:1px solid rgba(15,28,56,.12);border-radius:20px;padding:30px;box-shadow:0 18px 40px -24px rgba(23,48,96,.28);text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#606b82;font-size:14px;line-height:1.55;margin:0 0 18px}a.btn{display:inline-block;background:#0b1426;color:#fff;text-decoration:none;padding:11px 20px;border-radius:999px;font-size:13.5px;font-weight:600}</style></head><body><div class="card"><h1>' + (ok ? '\u2713 ' : '') + title + '</h1><p>' + escHtml(message) + (email ? ' <b>' + escHtml(email) + '</b>' : '') + '</p><a class="btn" href="' + href + '">Back to LilanHQ</a></div></body></html>';
  }

  let tempOAuthServer = null;
  let tempOAuthTimer = null;
  function startTempCallback(ru, mainHost) {
    if (tempOAuthServer) { try { tempOAuthServer.close(); } catch (_) {} tempOAuthServer = null; }
    const port = Number(ru.port) || 80;
    const bindHost = ru.hostname === 'localhost' ? '127.0.0.1' : ru.hostname;
    const backUrl = 'http://' + mainHost;
    const srv = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://localhost');
        if (u.pathname !== ru.pathname) { res.writeHead(404); res.end('Not found'); return; }
        const result = await completeGoogleOAuth(u.searchParams, backUrl);
        res.writeHead(result.ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(oauthResultHtml(result.ok, result.ok ? 'You can close this tab and return to LilanHQ. Connected as' : (result.message || 'Something went wrong.'), result.email || '', backUrl));
        try { srv.close(); } catch (_) {}
        if (tempOAuthServer === srv) tempOAuthServer = null;
      } catch (err) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Gmail connection failed.');
      }
    });
    return new Promise((resolve, reject) => {
      srv.once('error', (err) => { reject(err); });
      srv.listen(port, bindHost, () => {
        tempOAuthServer = srv;
        clearTimeout(tempOAuthTimer);
        tempOAuthTimer = setTimeout(function () { if (tempOAuthServer === srv) { try { srv.close(); } catch (_) {} tempOAuthServer = null; } }, 10 * 60 * 1000);
        if (tempOAuthTimer.unref) tempOAuthTimer.unref();
        resolve(srv);
      });
    });
  }

  async function startGoogleOAuth(req, res, kind) {
    const g = store.getGmail();
    if (!g.clientId || !g.clientSecret) {
      // A human hitting these links directly gets a friendly page, never a raw JSON error or a broken Google screen.
      const gbpUnavailable = kind === 'gbp';
      const title = gbpUnavailable ? 'Google Business Profile isn&rsquo;t available yet' : (kind === 'gcal' ? 'Google Calendar isn&rsquo;t set up yet' : 'Gmail isn&rsquo;t set up yet');
      const msg = gbpUnavailable
        ? 'Direct Google Business Profile sync has to be approved by Google first, so there&rsquo;s nothing to connect right now. Reviews still work by pasting them in, or automatically from Google review emails in Gmail.'
        : 'This connection needs a one-time Google Cloud setup &mdash; it&rsquo;s done for you during onboarding. Head back to LilanHQ &rarr; Admin &rarr; Connections for the steps.';
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + (gbpUnavailable ? 'Google Business Profile isn\'t available yet' : 'Not set up yet') + ' - LilanHQ</title></head><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f3ef;color:#0b1322;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px"><div style="max-width:460px;background:#fff;border:1px solid rgba(15,28,56,.1);border-radius:20px;padding:28px;box-shadow:0 18px 40px -18px rgba(23,48,96,.2)"><h1 style="font-size:21px;margin:0 0 10px">' + title + '</h1><p style="color:#606b82;line-height:1.55;margin:0 0 18px">' + msg + '</p><a href="/app#admin" style="display:inline-block;background:#0b1322;color:#fff;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:999px;font-size:14px">Back to LilanHQ</a></div></body></html>');
    }
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const loopbackReq = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqHost);
    const reqProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || (loopbackReq ? 'http' : 'https');
    let redirectUri = '';
    if (loopbackReq) {
      let fallbackPort = process.env.PORT || 8899;
      try { const a = server.address(); if (a && a.port) fallbackPort = a.port; } catch (_) {}
      const host = reqHost || ('127.0.0.1:' + fallbackPort);
      redirectUri = g.redirectUri || ('http://' + host + '/api/connect/gmail/callback');
      let ru = null;
      try { ru = new URL(redirectUri); } catch (_) { return json(res, 400, { error: 'The saved Redirect URI is not a valid URL.' }); }
      if (ru.protocol !== 'http:' || (ru.hostname !== 'localhost' && ru.hostname !== '127.0.0.1')) {
        return json(res, 400, { error: 'Redirect URI must be a local http://localhost or http://127.0.0.1 address.' });
      }
      const sameHost = ru.host === host || ((ru.port || '80') === (host.split(':')[1] || '80'));
      const isMain = ru.pathname === '/api/connect/gmail/callback' && sameHost;
      if (!isMain) {
        try {
          await startTempCallback(ru, host);
        } catch (err) {
          return json(res, 409, { error: 'Cannot listen on port ' + (Number(ru.port) || 80) + ' for the OAuth callback (' + (err.code || err.message) + '). Free the port or change the Redirect URI in Settings.' });
        }
      }
    } else {
      // Hosted (https) deployment: Google returns straight to this server's own public callback URL.
      // OAuth needs the redirect URI to match exactly, so derive it from the incoming request's host.
      redirectUri = reqProto + '://' + reqHost + '/api/connect/gmail/callback';
    }
    const state = gmailLib.randomState();
    if (kind === 'gcal') store.updateGcal({ oauthState: state, oauthStateAt: Date.now() });
    else if (kind === 'gbp') store.updateGbp({ oauthState: state, oauthStateAt: Date.now() });
    else store.updateGmail({ oauthState: state, oauthStateAt: Date.now() });
    const authUrl = kind === 'gcal'
      ? gcalLib.buildAuthUrl({ clientId: g.clientId, redirectUri, state })
      : (kind === 'gbp' ? gbpLib.buildAuthUrl({ clientId: g.clientId, redirectUri, state }) : gmailLib.buildAuthUrl({ clientId: g.clientId, redirectUri, state }));
    res.writeHead(302, { location: authUrl, 'cache-control': 'no-store' });
    res.end();
  }
  function startGmailOAuth(req, res) { return startGoogleOAuth(req, res, 'gmail'); }
  function startGcalOAuth(req, res) { return startGoogleOAuth(req, res, 'gcal'); }
  function startGbpOAuth(req, res) { return startGoogleOAuth(req, res, 'gbp'); }

  /* Make sure every open item has a draft (template only on boot - never spends AI usage). */
  function ensureDrafts() {
    const ts = { ...store.getSettings(), aiKey: '' };
    for (const r of store.getCollection('reviews')) {
      if (r.status === 'pending' && !String(r.draft || '').trim()) {
        store.updateItem('reviews', r.id, { draft: templateReply(r, ts), draftSource: 'template', draftNote: 'Smart template (no AI key needed)' });
      }
    }
    for (const e of store.getCollection('emails')) {
      const patch = {};
      if (!e.category) patch.category = classifyEmail(e);
      if (e.status === 'pending' && !String(e.draft || '').trim()) {
        patch.draft = templateEmailReply(e, ts);
        patch.draftSource = 'template';
        patch.draftNote = 'Smart template (no AI key needed)';
      }
      if (Object.keys(patch).length) store.updateItem('emails', e.id, patch);
    }
    for (const l of store.getCollection('leads')) {
      const patch = {};
      if (!l.temperature) patch.temperature = temperatureOf(l);
      if (l.status === 'new' && !String(l.draft || '').trim()) {
        patch.draft = templateLeadReply(l, ts);
        patch.draftSource = 'template';
        patch.draftNote = 'Smart template (no AI key needed)';
      }
      if (Object.keys(patch).length) store.updateItem('leads', l.id, patch);
    }
  }
  ensureDrafts();

  function statePayload() {
    const reviews = store.getCollection('reviews').slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const emails = store.getCollection('emails').slice().sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0));
    const leads = store.getCollection('leads').slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const quotes = store.getCollection('quotes').slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const invoices = store.getCollection('invoices').slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const reminders = store.getCollection('reminders').slice().sort((a, b) => (a.dueAt || 0) - (b.dueAt || 0));
    const documents = store.getCollection('documents').slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const bookings = leads.filter((l) => l.booking).map((l) => Object.assign({ leadId: l.id, name: l.name || '', phone: l.phone || '', email: l.email || '', status: l.status || '' }, l.booking));
    return {
      settings: store.publicSettings(),
      reviews, emails, leads, quotes, invoices, reminders, documents, bookings,
      catalogue: store.getCatalogue(),
      activity: store.getActivity().slice(0, 200),
      notifications: store.getNotifications().slice(0, 50),
      gmail: gmailStatus(),
      gcal: gcalStatus(),
      gbp: gbpStatus(),
      sms: smsStatus(),
      channels: channelsStatus(),
      webhook: webhookStatus(),
      capabilities: { ocr: process.platform === 'win32' || TESSERACT },
      account: (() => { const a = store.getAuth(); return { hasAccount: Boolean(a.email), email: a.email || '', name: a.name || '' }; })(),
      stats: {
        reviews: reviewStats(reviews),
        emails: emailStats(emails),
        leads: leadStats(leads),
        quotes: quoteStats(quotes, store.getSettings().currency),
        documents: docStats(documents)
      }
    };
  }

  /* Create (or return) the invoice for a quote - used when a quote is accepted so the money loop starts automatically. */
  function createInvoiceFromQuote(quote, now) {
    const existing = store.getCollection('invoices').find((inv) => inv.quoteId === quote.id);
    if (existing) return existing;
    const settings = store.getSettings();
    const t = now || Date.now();
    const invoice = {
      id: newId('i'), ref: store.nextInvoiceRef(t), quoteId: quote.id, quoteRef: quote.ref,
      customerName: quote.customerName, customerEmail: quote.customerEmail, notes: quote.notes || '',
      items: quote.items.map((it) => ({ ...it })), total: quote.total, currency: quote.currency || settings.currency || 'EUR',
      status: 'unpaid', createdAt: t, dueAt: t + 14 * 86400000, sentAt: null, emailedAt: null, paidAt: null, reviewRequestedAt: null, lastReminderAt: null
    };
    store.addItem('invoices', invoice);
    store.addActivity({ module: 'invoices', type: 'invoice_created', itemId: invoice.id, who: invoice.customerName, label: invoice.ref });
    return invoice;
  }

  function serveStatic(req, res, pathname) {
    const rel = pathname === '/' ? 'index.html' : (pathname === '/app' || pathname === '/app/' || pathname === '/demo' || pathname === '/demo/' ? 'app.html' : (pathname === '/enquiry' || pathname === '/enquiry/' ? 'enquiry.html' : (pathname === '/apply' || pathname === '/apply/' ? 'apply.html' : (pathname === '/book' || pathname === '/book/' ? 'book.html' : (pathname === '/login' || pathname === '/login/' ? 'login.html' : (pathname === '/privacy' || pathname === '/privacy/' ? 'privacy.html' : (pathname === '/pilot' || pathname === '/pilot/' ? 'pilot.html' : pathname.replace(/^\/+/, ''))))))));
    if (rel === 'favicon.ico') { res.writeHead(204); res.end(); return; }
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(path.resolve(PUBLIC_DIR) + path.sep) && file !== path.resolve(PUBLIC_DIR)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      const isMedia = ['.mp4', '.webm', '.png', '.jpg', '.jpeg', '.svg', '.ico', '.pdf', '.woff2'].indexOf(ext) !== -1;
      const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': isMedia ? 'public, max-age=3600' : 'no-store' };
      const range = req.headers.range;
      if (range && isMedia) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
        if (m) {
          let start = m[1] === '' ? null : parseInt(m[1], 10);
          let end = m[2] === '' ? null : parseInt(m[2], 10);
          if (start === null && end !== null) { start = Math.max(0, st.size - end); end = st.size - 1; }
          if (start !== null && end === null) end = st.size - 1;
          if (start === null || isNaN(start) || isNaN(end) || start > end || start >= st.size) {
            res.writeHead(416, { 'content-range': 'bytes */' + st.size });
            res.end();
            return;
          }
          end = Math.min(end, st.size - 1);
          res.writeHead(206, Object.assign({}, headers, { 'content-range': 'bytes ' + start + '-' + end + '/' + st.size, 'content-length': end - start + 1 }));
          if (req.method === 'HEAD') { res.end(); return; }
          fs.createReadStream(file, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(200, Object.assign({}, headers, { 'content-length': st.size }));
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).pipe(res);
    });
  }

  /* ---------- reviews ---------- */

  async function handleReviews(req, res, method, id, action) {
    if (method === 'POST' && !id) {
      const body = await readBody(req);
      if (tooLong(body.author, 60)) return json(res, 400, { error: 'Reviewer name is too long (max 60 characters).' });
      if (tooLong(body.text, 1500)) return json(res, 400, { error: 'Review text is too long (max 1500 characters).' });
      if (tooLong(body.source, 24)) return json(res, 400, { error: 'Source is too long (max 24 characters).' });
      const author = cleanStr(body.author, 60);
      const text = cleanStr(body.text, 1500);
      const rating = body.rating;
      if (author.length < 1) return json(res, 400, { error: 'Please enter the reviewer name.' });
      if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) return json(res, 400, { error: 'Rating must be a whole number from 1 to 5.' });
      if (text.length < 2) return json(res, 400, { error: 'Please enter the review text.' });
      const review = store.addReview({ author, text, rating, source: cleanStr(body.source, 24) || 'Google' });
      const result = await draftReply(review, store.getSettings());
      const updated = store.updateReview(review.id, { draft: result.draft, draftSource: result.source, draftNote: result.note });
      notify({ module: 'reviews', type: 'new_review', itemId: updated.id, title: 'New review from ' + updated.author + ' (' + updated.rating + '\u2605)', body: updated.text.slice(0, 120) });
      return json(res, 201, { review: updated, state: statePayload() });
    }
    if (!id) return json(res, 404, { error: 'Unknown API route.' });
    const review = store.getReview(id);
    if (!review) return json(res, 404, { error: 'Review not found.' });

    if (method === 'PATCH' && !action) {
      const body = await readBody(req);
      if (review.status !== 'pending') return json(res, 409, { error: 'Only pending reviews can be edited.' });
      if (typeof body.draft !== 'string') return json(res, 400, { error: 'Nothing to save.' });
      if (tooLong(body.draft, 2000)) return json(res, 400, { error: 'Reply is too long (max 2000 characters).' });
      const updated = store.updateReview(id, { draft: body.draft.replace(/\r\n/g, '\n').slice(0, 2000), draftSource: 'edited', draftNote: 'Edited by you' });
      return json(res, 200, { review: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'regenerate') {
      if (review.status !== 'pending') return json(res, 409, { error: 'Only pending reviews can be regenerated.' });
      const gen = (Number(review.draftGen) || 0) + 1;
      const result = await draftReply(review, store.getSettings(), { variant: gen });
      const updated = store.updateReview(id, { draft: result.draft, draftSource: result.source, draftNote: result.note, draftGen: gen });
      return json(res, 200, { review: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'approve') {
      if (review.status !== 'pending') return json(res, 409, { error: 'This review was already handled.' });
      const body = await readBody(req);
      if (tooLong(body.draft, 2000)) return json(res, 400, { error: 'Reply is too long (max 2000 characters).' });
      const draft = typeof body.draft === 'string' ? body.draft.replace(/\r\n/g, '\n').trim().slice(0, 2000) : String(review.draft || '').trim();
      if (!draft) return json(res, 400, { error: 'Write or generate a reply before approving.' });
      let postedVia = 'copy';
      if (review.googleReviewId) {
        const gb = store.getGbp();
        if (!gb.tokens || !gb.tokens.refreshToken) return json(res, 409, { error: 'Connect Google Business Profile in Admin to post this reply to Google (or copy it yourself).' });
        try {
          const accessToken = await gbpAccessToken();
          const fresh = store.getReview(id);
          if (!fresh || fresh.status !== 'pending') return json(res, 409, { error: 'This review was already handled.' });
          const rname = fresh.googleReviewName || ((gb.locationName || '') + '/reviews/' + fresh.googleReviewId);
          await gbpLib.updateReply(accessToken, rname, draft, fetch);
          postedVia = 'google';
        } catch (err) {
          const cur = store.getGbp();
          if (cur.tokens) store.updateGbp({ lastError: String(err.message || 'Post failed').slice(0, 180) });
          return json(res, 502, { error: 'Google reply failed: ' + (err.message || 'unknown error') });
        }
      }
      const updated = store.updateReview(id, { draft, status: 'posted', postedAt: Date.now(), postedVia });
      store.addActivity({ module: 'reviews', type: 'posted', reviewId: id, itemId: id, author: updated.author, who: updated.author, rating: updated.rating, reply: draft, via: postedVia });
      return json(res, 200, { review: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'skip') {
      if (review.status !== 'pending') return json(res, 409, { error: 'This review was already handled.' });
      const updated = store.updateReview(id, { status: 'skipped', skippedAt: Date.now() });
      store.addActivity({ module: 'reviews', type: 'skipped', reviewId: id, itemId: id, author: updated.author, who: updated.author, rating: updated.rating });
      return json(res, 200, { review: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'reopen') {
      if (review.status === 'pending') return json(res, 200, { review, state: statePayload() });
      const updated = store.updateReview(id, { status: 'pending', postedAt: null, skippedAt: null });
      store.addActivity({ module: 'reviews', type: 'reopened', reviewId: id, itemId: id, author: updated.author, who: updated.author, rating: updated.rating });
      return json(res, 200, { review: updated, state: statePayload() });
    }
    if (method === 'DELETE' && !action) {
      store.deleteReview(id);
      return json(res, 200, { ok: true, state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  /* ---------- emails ---------- */

  async function handleEmails(req, res, method, id, action) {
    if (method === 'POST' && !id) {
      const body = await readBody(req);
      if (tooLong(body.fromName, 60)) return json(res, 400, { error: 'Sender name is too long (max 60 characters).' });
      if (tooLong(body.fromEmail, 120)) return json(res, 400, { error: 'Email address is too long (max 120 characters).' });
      if (tooLong(body.subject, 160)) return json(res, 400, { error: 'Subject is too long (max 160 characters).' });
      if (tooLong(body.body, 3000)) return json(res, 400, { error: 'Email text is too long (max 3000 characters).' });
      const fromName = cleanStr(body.fromName, 60);
      const fromEmail = cleanStr(body.fromEmail, 120);
      const subject = cleanStr(body.subject, 160);
      const text = cleanStr(body.body, 3000);
      if (fromName.length < 1) return json(res, 400, { error: 'Please enter the sender name.' });
      if (!EMAIL_RE.test(fromEmail)) return json(res, 400, { error: 'Please enter a valid email address.' });
      if (subject.length < 1) return json(res, 400, { error: 'Please enter a subject.' });
      if (text.length < 2) return json(res, 400, { error: 'Please enter the email text.' });
      const email = store.addItem('emails', {
        id: newId('e'), fromName, fromEmail, subject, body: text, receivedAt: Date.now(),
        category: '', status: 'pending', draft: '', draftSource: '', draftNote: ''
      });
      const result = await draftEmailReply(email, store.getSettings());
      const updated = store.updateItem('emails', email.id, { category: result.category, draft: result.draft, draftSource: result.source, draftNote: result.note });
      notify({ module: 'emails', type: 'new_email', itemId: updated.id, title: 'New email from ' + updated.fromName, body: updated.subject });
      return json(res, 201, { email: updated, state: statePayload() });
    }
    if (!id) return json(res, 404, { error: 'Unknown API route.' });
    const email = store.getItem('emails', id);
    if (!email) return json(res, 404, { error: 'Email not found.' });

    if (method === 'PATCH' && !action) {
      const body = await readBody(req);
      if (email.status !== 'pending') return json(res, 409, { error: 'Only pending emails can be edited.' });
      if (typeof body.draft !== 'string') return json(res, 400, { error: 'Nothing to save.' });
      if (tooLong(body.draft, 3000)) return json(res, 400, { error: 'Reply is too long (max 3000 characters).' });
      const updated = store.updateItem('emails', id, { draft: body.draft.replace(/\r\n/g, '\n').slice(0, 3000), draftSource: 'edited', draftNote: 'Edited by you' });
      return json(res, 200, { email: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'regenerate') {
      if (email.status !== 'pending') return json(res, 409, { error: 'Only pending emails can be regenerated.' });
      const gen = (Number(email.draftGen) || 0) + 1;
      const result = await draftEmailReply(email, store.getSettings(), { variant: gen });
      const updated = store.updateItem('emails', id, { category: result.category, draft: result.draft, draftSource: result.source, draftNote: result.note, draftGen: gen });
      return json(res, 200, { email: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'approve') {
      if (email.status !== 'pending') return json(res, 409, { error: 'This email was already handled.' });
      if (sendingIds.has(id)) return json(res, 409, { error: 'This reply is already being sent.' });
      sendingIds.add(id);
      try {
        const body = await readBody(req);
        if (tooLong(body.draft, 3000)) return json(res, 400, { error: 'Reply is too long (max 3000 characters).' });
        const draft = typeof body.draft === 'string' ? body.draft.replace(/\r\n/g, '\n').trim().slice(0, 3000) : String(email.draft || '').trim();
        if (!draft) return json(res, 400, { error: 'Write or generate a reply before sending.' });
        let viaGmail = false;
        if (email.gmailMessageId) {
          const g = store.getGmail();
          if (!g.tokens || !g.tokens.refreshToken) return json(res, 409, { error: 'Reconnect Gmail in Settings -> Connections to send this reply (or delete the email).' });
          if (!EMAIL_RE.test(String(email.fromEmail || ''))) return json(res, 422, { error: 'This message has no usable sender address to reply to.' });
          try {
            const accessToken = await gmailAccessToken();
            const fresh = store.getItem('emails', id);
            if (!fresh || fresh.status !== 'pending') return json(res, 409, { error: 'This email was already handled.' });
            const raw = gmailLib.buildRawReply({ to: email.fromEmail, subject: email.subject, body: draft, inReplyTo: email.gmailMessageIdHeader || undefined, references: email.gmailMessageIdHeader || undefined });
            await gmailLib.sendReply(accessToken, raw, email.gmailThreadId || '', fetch);
            try { await gmailLib.markRead(accessToken, email.gmailMessageId, fetch); } catch (_) {}
            viaGmail = true;
          } catch (err) {
            const cur = store.getGmail();
            if (cur.tokens) store.updateGmail({ lastError: String(err.message || 'Send failed').slice(0, 180) });
            return json(res, 502, { error: 'Gmail send failed: ' + (err.message || 'unknown error') });
          }
        }
        const updated = store.updateItem('emails', id, { draft, status: 'sent', sentAt: Date.now(), sentVia: viaGmail ? 'gmail' : 'demo' });
        store.addActivity({ module: 'emails', type: 'email_sent', itemId: id, who: updated.fromName, subject: updated.subject, category: updated.category, reply: draft, via: viaGmail ? 'gmail' : 'demo' });
        return json(res, 200, { email: updated, state: statePayload() });
      } finally {
        sendingIds.delete(id);
      }
    }
    if (method === 'POST' && action === 'skip') {
      if (email.status !== 'pending') return json(res, 409, { error: 'This email was already handled.' });
      const updated = store.updateItem('emails', id, { status: 'skipped', skippedAt: Date.now() });
      store.addActivity({ module: 'emails', type: 'email_skipped', itemId: id, who: updated.fromName, subject: updated.subject });
      await markGmailRead(updated);
      return json(res, 200, { email: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'reopen') {
      if (email.status === 'pending') return json(res, 200, { email, state: statePayload() });
      const updated = store.updateItem('emails', id, { status: 'pending', sentAt: null, skippedAt: null });
      store.addActivity({ module: 'emails', type: 'reopened', itemId: id, who: updated.fromName, subject: updated.subject });
      return json(res, 200, { email: updated, state: statePayload() });
    }
    if (method === 'DELETE' && !action) {
      store.deleteItem('emails', id);
      await markGmailRead(email);
      return json(res, 200, { ok: true, state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  /* ---------- leads ---------- */

  async function handleLeads(req, res, method, id, action) {
    if (method === 'POST' && id === 'missed-call' && !action) {
      const body = await readBody(req);
      if (tooLong(body.phone, 40)) return json(res, 400, { error: 'Phone number is too long (max 40 characters).' });
      if (tooLong(body.name, 60)) return json(res, 400, { error: 'Caller name is too long (max 60 characters).' });
      const phone = cleanStr(body.phone, 40);
      if (phone.replace(/[^\d]/g, '').length < 7) return json(res, 400, { error: 'Enter the caller\'s phone number (at least 7 digits).' });
      const name = cleanStr(body.name, 60) || 'Missed caller';
      const s = store.getSettings();
      const sig = s.signature || s.businessName || 'us';
      const draft = 'Hi, sorry we missed your call! How can we help? Reply here or call us back on ' + (s.phone || 'our number') + '. - ' + sig;
      const lead = await addLeadRecord({ name, contact: phone, source: 'Missed call', message: 'Missed call from ' + phone + ' - we could not answer. Send a quick text back or call them.' });
      let updated = store.updateItem('leads', lead.id, { draft, draftSource: 'template', draftNote: 'Missed-call text-back draft', temperature: 'hot' });
      let smsSent = false;
      let smsError = '';
      if (body.autoSend === true) {
        const smsCfg = store.getSms();
        if (!smsCfg.accountSid || !smsCfg.authToken || !smsCfg.from) {
          smsError = 'Twilio is not configured.';
        } else {
          const sent = await sendTwilioSms(phone, draft);
          if (sent.ok) {
            smsSent = true;
            updated = store.updateItem('leads', lead.id, { status: 'contacted', contactedAt: Date.now(), sentVia: 'sms', draft });
            store.addActivity({ module: 'leads', type: 'lead_sms', itemId: lead.id, who: updated.name, reply: draft, via: 'twilio' });
          } else {
            smsError = sent.error || 'SMS failed';
          }
        }
      }
      return json(res, 201, { lead: updated, smsSent, smsError, state: statePayload() });
    }
    if (method === 'POST' && !id) {
      const body = await readBody(req);
      if (tooLong(body.name, 60)) return json(res, 400, { error: 'Lead name is too long (max 60 characters).' });
      if (tooLong(body.contact, 120)) return json(res, 400, { error: 'Contact is too long (max 120 characters).' });
      if (tooLong(body.message, 1500)) return json(res, 400, { error: 'Message is too long (max 1500 characters).' });
      if (tooLong(body.source, 40)) return json(res, 400, { error: 'Source is too long (max 40 characters).' });
      const name = cleanStr(body.name, 60);
      const contact = cleanStr(body.contact, 120);
      const message = cleanStr(body.message, 1500);
      const source = cleanStr(body.source, 40) || 'Website form';
      if (name.length < 1) return json(res, 400, { error: 'Please enter the lead name.' });
      if (contact.length < 3) return json(res, 400, { error: 'Please enter a phone number, email or handle.' });
      if (message.length < 2) return json(res, 400, { error: 'Please enter what the lead asked.' });
      const updated = await addLeadRecord({ name, contact, source, message });
      return json(res, 201, { lead: updated, state: statePayload() });
    }
    if (!id) return json(res, 404, { error: 'Unknown API route.' });
    const lead = store.getItem('leads', id);
    if (!lead) return json(res, 404, { error: 'Lead not found.' });

    if (method === 'PATCH' && !action) {
      const body = await readBody(req);
      const patch = {};
      if (typeof body.draft === 'string') {
        if (lead.status !== 'new') return json(res, 409, { error: 'Only new leads can be edited here.' });
        if (tooLong(body.draft, 2000)) return json(res, 400, { error: 'Message is too long (max 2000 characters).' });
        patch.draft = body.draft.replace(/\r\n/g, '\n').slice(0, 2000);
        patch.draftSource = 'edited';
        patch.draftNote = 'Edited by you';
      }
      if (typeof body.followUpDraft === 'string') {
        if (lead.status !== 'contacted' || lead.followUpSent) return json(res, 409, { error: 'This follow-up can no longer be edited.' });
        if (tooLong(body.followUpDraft, 2000)) return json(res, 400, { error: 'Message is too long (max 2000 characters).' });
        patch.followUpDraft = body.followUpDraft.replace(/\r\n/g, '\n').slice(0, 2000);
        patch.followUpSource = 'edited';
        patch.followUpNote = 'Edited by you';
      }
      if (!Object.keys(patch).length) return json(res, 400, { error: 'Nothing to save.' });
      const updated = store.updateItem('leads', id, patch);
      return json(res, 200, { lead: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'regenerate') {
      if (lead.status !== 'new') return json(res, 409, { error: 'Only new leads can be regenerated.' });
      const gen = (Number(lead.draftGen) || 0) + 1;
      const result = await draftLeadReply(lead, store.getSettings(), { variant: gen });
      const updated = store.updateItem('leads', id, { temperature: result.temperature, draft: result.draft, draftSource: result.source, draftNote: result.note, draftGen: gen });
      return json(res, 200, { lead: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'sms') {
      const body = await readBody(req);
      if (tooLong(body.text, 400)) return json(res, 400, { error: 'Text message is too long (max 400 characters).' });
      const text = typeof body.text === 'string' ? body.text.replace(/\r\n/g, '\n').trim().slice(0, 320) : String(lead.draft || '').trim().slice(0, 320);
      if (!text) return json(res, 400, { error: 'Write the text message first.' });
      const phone = String(lead.contact || '').trim();
      if (/@/.test(phone) || phone.replace(/[^\d]/g, '').length < 7) return json(res, 422, { error: 'This lead has no phone number to text.' });
      const smsCfg = store.getSms();
      if (!smsCfg.accountSid || !smsCfg.authToken || !smsCfg.from) return json(res, 409, { error: 'Connect Twilio in Admin -> SMS alerts to send text-backs automatically, or copy the message and send it from your phone.' });
      const sent = await sendTwilioSms(phone, text);
      if (!sent.ok) return json(res, 502, { error: 'Twilio send failed: ' + (sent.error || 'unknown error') });
      const patch = { draft: text };
      if (lead.status === 'new') { patch.status = 'contacted'; patch.contactedAt = Date.now(); patch.sentVia = 'sms'; }
      const updated = store.updateItem('leads', id, patch);
      store.addActivity({ module: 'leads', type: 'lead_sms', itemId: id, who: updated.name, reply: text, via: 'twilio' });
      return json(res, 200, { ok: true, lead: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'send') {
      if (lead.status !== 'new') return json(res, 409, { error: 'This lead was already contacted.' });
      if (sendingIds.has('lead:' + id)) return json(res, 409, { error: 'This reply is already being sent.' });
      sendingIds.add('lead:' + id);
      try {
        const body = await readBody(req);
        if (tooLong(body.draft, 2000)) return json(res, 400, { error: 'Message is too long (max 2000 characters).' });
        const draft = typeof body.draft === 'string' ? body.draft.replace(/\r\n/g, '\n').trim().slice(0, 2000) : String(lead.draft || '').trim();
        if (!draft) return json(res, 400, { error: 'Write or generate a reply before sending.' });
        let viaGmail = false;
        if (lead.gmailMessageId) {
          const g = store.getGmail();
          if (!g.tokens || !g.tokens.refreshToken) return json(res, 409, { error: 'Reconnect Gmail in Settings -> Connections to send this reply (or copy it yourself).' });
          if (!EMAIL_RE.test(String(lead.contact || ''))) return json(res, 422, { error: 'This lead has no usable email address to reply to.' });
          try {
            const accessToken = await gmailAccessToken();
            const fresh = store.getItem('leads', id);
            if (!fresh || fresh.status !== 'new') return json(res, 409, { error: 'This lead was already contacted.' });
            const raw = gmailLib.buildRawReply({ to: lead.contact, subject: lead.gmailSubject || 'Your enquiry', body: draft, inReplyTo: lead.gmailMessageIdHeader || undefined, references: lead.gmailMessageIdHeader || undefined });
            await gmailLib.sendReply(accessToken, raw, lead.gmailThreadId || '', fetch);
            try { await gmailLib.markRead(accessToken, lead.gmailMessageId, fetch); } catch (_) {}
            viaGmail = true;
          } catch (err) {
            const cur = store.getGmail();
            if (cur.tokens) store.updateGmail({ lastError: String(err.message || 'Send failed').slice(0, 180) });
            return json(res, 502, { error: 'Gmail send failed: ' + (err.message || 'unknown error') });
          }
        }
        const updated = store.updateItem('leads', id, { draft, status: 'contacted', contactedAt: Date.now(), sentVia: viaGmail ? 'gmail' : 'demo' });
        store.addActivity({ module: 'leads', type: 'lead_contacted', itemId: id, who: updated.name, temperature: updated.temperature, reply: draft, via: viaGmail ? 'gmail' : 'demo' });
        return json(res, 200, { lead: updated, state: statePayload() });
      } finally {
        sendingIds.delete('lead:' + id);
      }
    }
    if (method === 'POST' && action === 'followup-draft') {
      if (lead.status !== 'contacted') return json(res, 409, { error: 'Follow-ups are only for contacted leads.' });
      if (lead.followUpSent) return json(res, 409, { error: 'Follow-up already sent.' });
      const gen = (Number(lead.followUpGen) || 0) + 1;
      const result = await draftLeadFollowUp(lead, store.getSettings(), { variant: gen });
      const updated = store.updateItem('leads', id, { followUpDraft: result.draft, followUpSource: result.source, followUpNote: result.note, followUpGen: gen });
      return json(res, 200, { lead: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'followup-send') {
      if (lead.status !== 'contacted') return json(res, 409, { error: 'Follow-ups are only for contacted leads.' });
      if (lead.followUpSent) return json(res, 409, { error: 'Follow-up already sent.' });
      const body = await readBody(req);
      if (tooLong(body.draft, 2000)) return json(res, 400, { error: 'Message is too long (max 2000 characters).' });
      const draft = typeof body.draft === 'string' ? body.draft.replace(/\r\n/g, '\n').trim().slice(0, 2000) : String(lead.followUpDraft || '').trim();
      if (!draft) return json(res, 400, { error: 'Write or generate a follow-up before sending.' });
      let viaGmail = false;
      if (lead.gmailMessageId) {
        const g = store.getGmail();
        if (!g.tokens || !g.tokens.refreshToken) return json(res, 409, { error: 'Reconnect Gmail in Settings -> Connections to send this follow-up.' });
        if (!EMAIL_RE.test(String(lead.contact || ''))) return json(res, 422, { error: 'This lead has no usable email address to reply to.' });
        try {
          const accessToken = await gmailAccessToken();
          const raw = gmailLib.buildRawReply({ to: lead.contact, subject: lead.gmailSubject || 'Your enquiry', body: draft, inReplyTo: lead.gmailMessageIdHeader || undefined, references: lead.gmailMessageIdHeader || undefined });
          await gmailLib.sendReply(accessToken, raw, lead.gmailThreadId || '', fetch);
          viaGmail = true;
        } catch (err) {
          const cur = store.getGmail();
          if (cur.tokens) store.updateGmail({ lastError: String(err.message || 'Send failed').slice(0, 180) });
          return json(res, 502, { error: 'Gmail send failed: ' + (err.message || 'unknown error') });
        }
      }
      const updated = store.updateItem('leads', id, { followUpDraft: draft, followUpSent: true, followUpSentAt: Date.now(), followUpVia: viaGmail ? 'gmail' : 'demo' });
      store.addActivity({ module: 'leads', type: 'lead_followup', itemId: id, who: updated.name, reply: draft, via: viaGmail ? 'gmail' : 'demo' });
      return json(res, 200, { lead: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'review-request') {
      const body = await readBody(req);
      if (body.dismiss === true) {
        const updated = store.updateItem('leads', id, { reviewReminderAt: null });
        return json(res, 200, { lead: updated, state: statePayload() });
      }
      if (body.sent === true) {
        const draft = typeof body.draft === 'string' ? body.draft.replace(/\r\n/g, '\n').trim().slice(0, 1200) : String(lead.reviewDraft || '').trim();
        if (!draft) return json(res, 400, { error: 'Draft the review request first.' });
        const now = Date.now();
        const updated = store.updateItem('leads', id, { reviewDraft: draft, reviewRequestedAt: now, reviewReminderAt: now + 3 * 86400000 });
        store.addActivity({ module: 'leads', type: 'review_requested', itemId: id, who: updated.name, reply: draft });
        return json(res, 200, { lead: updated, state: statePayload() });
      }
      if (lead.status === 'new') return json(res, 409, { error: 'Reply to the lead first - review requests are for contacted or booked leads.' });
      const s = store.getSettings();
      const first = String(lead.name || '').trim().split(/\s+/)[0] || 'there';
      const biz = s.businessName || 'us';
      const link = String(s.reviewLink || '').trim();
      const sig = s.signature || biz;
      const draft = 'Hi ' + first + ', thanks again for choosing ' + biz + '! If you have a minute, a quick Google review really helps us' + (link ? ': ' + link : '.') + ' Thanks! - ' + sig;
      const updated = store.updateItem('leads', id, { reviewDraft: draft });
      return json(res, 200, { lead: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'status') {
      const body = await readBody(req);
      const status = String(body.status || '');
      if (!LEAD_STATUSES.has(status)) return json(res, 400, { error: 'Unknown lead status.' });
      const backTo = lead.contactedAt ? 'contacted' : 'new';
      const allowed = {
        new: ['cold', 'archived'],
        contacted: ['booked', 'cold', 'archived'],
        booked: ['contacted'],
        cold: [backTo],
        archived: [backTo]
      };
      if ((allowed[lead.status] || []).indexOf(status) === -1) {
        return json(res, 409, { error: 'Cannot move a lead from ' + lead.status + ' to ' + status + '.' });
      }
      const patch = { status };
      if (status === 'booked') patch.bookedAt = Date.now();
      if (status === 'contacted' && !lead.contactedAt) patch.contactedAt = Date.now();
      const updated = store.updateItem('leads', id, patch);
      if (status === 'booked') {
        store.addActivity({ module: 'leads', type: 'lead_booked', itemId: id, who: updated.name });
        notify({ module: 'leads', type: 'lead_booked', itemId: updated.id, title: 'Lead booked: ' + updated.name, body: 'Nice work - this lead is marked as booked.' });
      }
      else if (status === 'cold') store.addActivity({ module: 'leads', type: 'lead_cold', itemId: id, who: updated.name });
      else store.addActivity({ module: 'leads', type: 'lead_reopened', itemId: id, who: updated.name, label: status === 'contacted' ? 'Moved back to contacted' : 'Moved back to new' });
      return json(res, 200, { lead: updated, state: statePayload() });
    }
    if (method === 'DELETE' && !action) {
      if (lead.booking && lead.booking.googleEventId) {
        const gc = store.getGcal();
        if (gc.tokens && gc.tokens.refreshToken) {
          try {
            const at = await gcalAccessToken();
            await gcalLib.deleteEvent(at, gc.calendarId || 'primary', lead.booking.googleEventId, fetch);
          } catch (_) {}
        }
      }
      store.deleteItem('leads', id);
      return json(res, 200, { ok: true, state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  /* ---------- quotes ---------- */

  async function handleQuotes(req, res, method, id, action) {
    if (method === 'POST' && !id) {
      const body = await readBody(req);
      if (tooLong(body.customerName, 80)) return json(res, 400, { error: 'Customer name is too long (max 80 characters).' });
      if (tooLong(body.customerEmail, 120)) return json(res, 400, { error: 'Customer email is too long (max 120 characters).' });
      if (tooLong(body.notes, 1000)) return json(res, 400, { error: 'Notes are too long (max 1000 characters).' });
      const customerName = cleanStr(body.customerName, 80);
      const customerEmail = cleanStr(body.customerEmail, 120);
      if (customerName.length < 1) return json(res, 400, { error: 'Please enter the customer name.' });
      if (!EMAIL_RE.test(customerEmail)) return json(res, 400, { error: 'Please enter a valid customer email.' });
      if (!Array.isArray(body.items) || !body.items.length) return json(res, 400, { error: 'Pick at least one service for the quote.' });
      for (const it of body.items) {
        if (!it || typeof it !== 'object' || Array.isArray(it)) return json(res, 400, { error: 'Invalid quote items.' });
      }
      const now = Date.now();
      const settings = store.getSettings();
      let quote;
      try {
        quote = buildQuote({ customerName, customerEmail, notes: cleanStr(body.notes, 1000), items: body.items }, store.getCatalogue(), 'PENDING', now, { currency: settings.currency, validDays: settings.quoteValidDays });
      } catch (err) {
        return json(res, err.status || 400, { error: err.message || 'Could not build the quote.' });
      }
      quote.id = newId('q');
      quote.ref = store.nextQuoteRef(now);
      store.addItem('quotes', quote);
      store.addActivity({ module: 'quotes', type: 'quote_created', itemId: quote.id, who: quote.customerName, label: quote.ref });
      return json(res, 201, { quote, state: statePayload() });
    }
    if (!id) return json(res, 404, { error: 'Unknown API route.' });
    const quote = store.getItem('quotes', id);
    if (!quote) return json(res, 404, { error: 'Quote not found.' });

    if (method === 'POST' && action === 'email') {
      if (quote.status === 'declined' || quote.status === 'accepted') return json(res, 409, { error: 'This quote was already ' + quote.status + '.' });
      const g = store.getGmail();
      if (!g.tokens || !g.tokens.refreshToken) return json(res, 409, { error: 'Reconnect Gmail in Admin -> Gmail to send quotes by email (or use Open in Gmail).' });
      if (!EMAIL_RE.test(String(quote.customerEmail || ''))) return json(res, 422, { error: 'This quote has no usable customer email.' });
      const body = await readBody(req);
      if (tooLong(body.text, 4000)) return json(res, 400, { error: 'Quote email is too long (max 4000 characters).' });
      const text = typeof body.text === 'string' ? body.text.replace(/\r\n/g, '\n').trim().slice(0, 4000) : '';
      if (!text) return json(res, 400, { error: 'Write the quote email first.' });
      try {
        const accessToken = await gmailAccessToken();
        const raw = gmailLib.buildRawReply({ to: quote.customerEmail, subject: 'Quote ' + quote.ref + ' from ' + (store.getSettings().businessName || 'us'), body: text, plain: true });
        await gmailLib.sendReply(accessToken, raw, '', fetch);
      } catch (err) {
        const cur = store.getGmail();
        if (cur.tokens) store.updateGmail({ lastError: String(err.message || 'Send failed').slice(0, 180) });
        return json(res, 502, { error: 'Gmail send failed: ' + (err.message || 'unknown error') });
      }
      const now = Date.now();
      const patch = { emailedAt: now, emailVia: 'gmail' };
      if (quote.status === 'draft') {
        const fdays = Number(store.getSettings().followUpDays) || 2;
        patch.status = 'sent'; patch.sentAt = now; patch.followUpAt = now + fdays * 86400000; patch.followUpSentAt = null;
      }
      const updated = store.updateItem('quotes', id, patch);
      store.addActivity({ module: 'quotes', type: 'quote_sent', itemId: id, who: updated.customerName, label: updated.ref, via: 'gmail' });
      return json(res, 200, { quote: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'send') {
      if (quote.status !== 'draft') return json(res, 409, { error: 'Only draft quotes can be sent.' });
      const fdays = Number(store.getSettings().followUpDays) || 2;
      const updated = store.updateItem('quotes', id, { status: 'sent', sentAt: Date.now(), followUpAt: Date.now() + fdays * 86400000, followUpSentAt: null });
      store.addActivity({ module: 'quotes', type: 'quote_sent', itemId: id, who: updated.customerName, label: updated.ref });
      return json(res, 200, { quote: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'follow-up') {
      if (quote.status !== 'sent') return json(res, 409, { error: 'Follow-ups are only for sent quotes.' });
      const body = await readBody(req);
      if (tooLong(body.text, 1500)) return json(res, 400, { error: 'Follow-up message is too long (max 1500 characters).' });
      let via = 'demo';
      if (body.sendViaGmail === true) {
        const g = store.getGmail();
        if (!g.tokens || !g.tokens.refreshToken) return json(res, 409, { error: 'Reconnect Gmail in Admin -> Gmail to send this follow-up (or copy it yourself).' });
        if (!EMAIL_RE.test(String(quote.customerEmail || ''))) return json(res, 422, { error: 'This quote has no usable customer email.' });
        const text = typeof body.text === 'string' ? body.text.replace(/\r\n/g, '\n').trim().slice(0, 1500) : '';
        if (!text) return json(res, 400, { error: 'Write the follow-up message first.' });
        try {
          const accessToken = await gmailAccessToken();
          const raw = gmailLib.buildRawReply({ to: quote.customerEmail, subject: 'Following up on quote ' + quote.ref + ' from ' + (store.getSettings().businessName || 'us'), body: text, plain: true });
          await gmailLib.sendReply(accessToken, raw, '', fetch);
          via = 'gmail';
        } catch (err) {
          const cur = store.getGmail();
          if (cur.tokens) store.updateGmail({ lastError: String(err.message || 'Send failed').slice(0, 180) });
          return json(res, 502, { error: 'Gmail send failed: ' + (err.message || 'unknown error') });
        }
      }
      const updated = store.updateItem('quotes', id, { followUpAt: null, followUpSentAt: Date.now(), followUpVia: via });
      store.addActivity({ module: 'quotes', type: 'quote_follow_up', itemId: id, who: updated.customerName, label: updated.ref, via });
      return json(res, 200, { quote: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'accept') {
      if (quote.status !== 'sent') return json(res, 409, { error: 'Only sent quotes can be accepted.' });
      const body = await readBody(req);
      const sigName = cleanStr(body.signatureName, 100);
      const now = Date.now();
      const patch = { status: 'accepted', decidedAt: now, followUpAt: null };
      if (sigName) { patch.signatureName = sigName; patch.signatureAt = now; }
      const updated = store.updateItem('quotes', id, patch);
      store.addActivity({ module: 'quotes', type: 'quote_accepted', itemId: id, who: updated.customerName, label: updated.ref });
      notify({ module: 'quotes', type: 'quote_accepted', itemId: updated.id, title: 'Quote ' + updated.ref + ' accepted', body: updated.customerName + ' accepted the quote' + (sigName ? ' (signed ' + sigName + ')' : '') + '.' });
      const invoice = createInvoiceFromQuote(updated, now);
      return json(res, 200, { quote: updated, invoice, state: statePayload() });
    }
    if (method === 'POST' && action === 'decline') {
      if (quote.status !== 'sent') return json(res, 409, { error: 'Only sent quotes can be declined.' });
      const updated = store.updateItem('quotes', id, { status: 'declined', decidedAt: Date.now(), followUpAt: null });
      store.addActivity({ module: 'quotes', type: 'quote_declined', itemId: id, who: updated.customerName, label: updated.ref });
      notify({ module: 'quotes', type: 'quote_declined', itemId: updated.id, title: 'Quote ' + updated.ref + ' declined', body: updated.customerName + ' declined the quote.' });
      return json(res, 200, { quote: updated, state: statePayload() });
    }
    if (method === 'DELETE' && !action) {
      store.deleteItem('quotes', id);
      return json(res, 200, { ok: true, state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  /* ---------- public quote signing (capability link: /api/quote-public/<id>/accept|decline) ---------- */

  async function handleQuotePublic(req, res, method, id, action) {
    if (method !== 'POST' || !id || (action !== 'accept' && action !== 'decline')) return json(res, 404, { error: 'Unknown API route.' });
    if (tooManyHits(intakeHits, 'qp:' + clientKey(req), 20, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many requests. Please try again in a few minutes.' });
    const quote = store.getItem('quotes', id);
    if (!quote) return json(res, 404, { error: 'Quote not found.' });
    if (quote.status !== 'sent') return json(res, 409, { error: 'This quote can no longer be ' + (action === 'accept' ? 'accepted' : 'declined') + ' (it is already ' + quote.status + ').' });
    const body = await readBody(req);
    const now = Date.now();
    if (action === 'decline') {
      const updated = store.updateItem('quotes', id, { status: 'declined', decidedAt: now, followUpAt: null });
      store.addActivity({ module: 'quotes', type: 'quote_declined', itemId: id, who: updated.customerName, label: updated.ref, via: 'public link' });
      notify({ module: 'quotes', type: 'quote_declined', itemId: updated.id, title: 'Quote ' + updated.ref + ' declined', body: updated.customerName + ' declined the quote.' });
      return json(res, 200, { ok: true, quote: updated });
    }
    if (tooLong(body.name, 100)) return json(res, 400, { error: 'Name is too long (max 100 characters).' });
    const name = cleanStr(body.name, 100);
    if (name.length < 2) return json(res, 400, { error: 'Please type your full name to sign and accept.' });
    const updated = store.updateItem('quotes', id, { status: 'accepted', decidedAt: now, followUpAt: null, signatureName: name, signatureAt: now });
    store.addActivity({ module: 'quotes', type: 'quote_accepted', itemId: id, who: updated.customerName, label: updated.ref, via: 'public link', reply: 'Signed: ' + name });
    notify({ module: 'quotes', type: 'quote_accepted', itemId: updated.id, title: 'Quote ' + updated.ref + ' accepted', body: updated.customerName + ' signed and accepted the quote.' });
    const invoice = createInvoiceFromQuote(updated, now);
    return json(res, 200, { ok: true, quote: updated, invoice });
  }

  /* ---------- service reminders ---------- */

  async function handleReminders(req, res, method, id, action) {
    if (method === 'POST' && !id) {
      const body = await readBody(req);
      if (tooLong(body.customerName, 80)) return json(res, 400, { error: 'Customer name is too long (max 80 characters).' });
      if (tooLong(body.customerEmail, 120)) return json(res, 400, { error: 'Customer email is too long (max 120 characters).' });
      if (tooLong(body.note, 300)) return json(res, 400, { error: 'Reminder note is too long (max 300 characters).' });
      const customerName = cleanStr(body.customerName, 80);
      const customerEmail = cleanStr(body.customerEmail, 120);
      if (customerName.length < 1) return json(res, 400, { error: 'Please enter the customer name.' });
      if (customerEmail && !EMAIL_RE.test(customerEmail)) return json(res, 400, { error: 'Please enter a valid customer email.' });
      const now = Date.now();
      let dueAt;
      if (body.dueAt !== undefined) {
        dueAt = Number(body.dueAt);
        if (!Number.isFinite(dueAt) || dueAt < now) return json(res, 400, { error: 'Reminder date must be in the future.' });
      } else {
        const monthsRaw = body.months === undefined ? 6 : Number(body.months);
        const months = Math.round(monthsRaw);
        if (!Number.isFinite(monthsRaw) || months < 1 || months > 24) return json(res, 400, { error: 'Remind between 1 and 24 months from now.' });
        dueAt = now + Math.round(months * 30.4375 * 86400000);
      }
      const item = { id: newId('m'), customerName, customerEmail, note: cleanStr(body.note, 300), dueAt, createdAt: now, doneAt: null };
      store.addItem('reminders', item);
      store.addActivity({ module: 'reminders', type: 'reminder_created', itemId: item.id, who: customerName, label: item.note || 'Service reminder' });
      return json(res, 201, { reminder: item, state: statePayload() });
    }
    if (!id) return json(res, 404, { error: 'Unknown API route.' });
    const rem = store.getItem('reminders', id);
    if (!rem) return json(res, 404, { error: 'Reminder not found.' });
    if (method === 'POST' && action === 'done') {
      const updated = store.updateItem('reminders', id, { doneAt: Date.now() });
      store.addActivity({ module: 'reminders', type: 'reminder_done', itemId: id, who: updated.customerName, label: updated.note || 'Service reminder' });
      return json(res, 200, { reminder: updated, state: statePayload() });
    }
    if (method === 'DELETE' && !action) {
      store.deleteItem('reminders', id);
      return json(res, 200, { ok: true, state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  /* ---------- invoices (quote -> invoice -> paid -> review request) ---------- */

  async function handleInvoices(req, res, method, id, action) {
    if (method === 'POST' && !id) {
      const body = await readBody(req);
      const now = Date.now();
      const settings = store.getSettings();
      const dueDays = 14;
      let base;
      if (body.quoteId !== undefined) {
        if (typeof body.quoteId !== 'string') return json(res, 400, { error: 'Invalid quote.' });
        const quote = store.getItem('quotes', String(body.quoteId));
        if (!quote) return json(res, 404, { error: 'Quote not found.' });
        if (quote.status !== 'accepted') return json(res, 409, { error: 'Only accepted quotes can be turned into an invoice.' });
        const existing = store.getCollection('invoices').find((inv) => inv.quoteId === quote.id);
        if (existing) return json(res, 409, { error: 'This quote already has an invoice (' + existing.ref + ').' });
        base = { customerName: quote.customerName, customerEmail: quote.customerEmail, notes: quote.notes || '', items: quote.items.map((it) => ({ ...it })), total: quote.total, currency: quote.currency || settings.currency || 'EUR', quoteId: quote.id, quoteRef: quote.ref };
      } else {
        if (tooLong(body.customerName, 80)) return json(res, 400, { error: 'Customer name is too long (max 80 characters).' });
        if (tooLong(body.customerEmail, 120)) return json(res, 400, { error: 'Customer email is too long (max 120 characters).' });
        if (tooLong(body.notes, 1000)) return json(res, 400, { error: 'Notes are too long (max 1000 characters).' });
        const customerName = cleanStr(body.customerName, 80);
        const customerEmail = cleanStr(body.customerEmail, 120);
        if (customerName.length < 1) return json(res, 400, { error: 'Please enter the customer name.' });
        if (!EMAIL_RE.test(customerEmail)) return json(res, 400, { error: 'Please enter a valid customer email.' });
        if (!Array.isArray(body.items) || !body.items.length) return json(res, 400, { error: 'Pick at least one service for the invoice.' });
        for (const it of body.items) {
          if (!it || typeof it !== 'object' || Array.isArray(it)) return json(res, 400, { error: 'Invalid invoice items.' });
        }
        let built;
        try {
          built = buildQuote({ customerName, customerEmail, notes: cleanStr(body.notes, 1000), items: body.items }, store.getCatalogue(), 'PENDING', now, { currency: settings.currency, validDays: settings.quoteValidDays });
        } catch (err) {
          return json(res, err.status || 400, { error: err.message || 'Could not build the invoice.' });
        }
        base = { customerName: built.customerName, customerEmail: built.customerEmail, notes: built.notes, items: built.items, total: built.total, currency: built.currency, quoteId: null, quoteRef: '' };
      }
      const invoice = Object.assign({ id: newId('i'), ref: store.nextInvoiceRef(now) }, base, { status: 'unpaid', createdAt: now, dueAt: now + dueDays * 86400000, sentAt: null, emailedAt: null, paidAt: null, reviewRequestedAt: null, lastReminderAt: null });
      store.addItem('invoices', invoice);
      store.addActivity({ module: 'invoices', type: 'invoice_created', itemId: invoice.id, who: invoice.customerName, label: invoice.ref });
      return json(res, 201, { invoice, state: statePayload() });
    }
    if (!id) return json(res, 404, { error: 'Unknown API route.' });
    const invoice = store.getItem('invoices', id);
    if (!invoice) return json(res, 404, { error: 'Invoice not found.' });

    if (method === 'POST' && action === 'email') {
      if (invoice.status === 'paid') return json(res, 409, { error: 'This invoice is already paid.' });
      const g = store.getGmail();
      if (!g.tokens || !g.tokens.refreshToken) return json(res, 409, { error: 'Reconnect Gmail in Admin -> Gmail to send invoices by email (or use Open in Gmail).' });
      if (!EMAIL_RE.test(String(invoice.customerEmail || ''))) return json(res, 422, { error: 'This invoice has no usable customer email.' });
      const body = await readBody(req);
      if (tooLong(body.text, 4000)) return json(res, 400, { error: 'Invoice email is too long (max 4000 characters).' });
      const text = typeof body.text === 'string' && body.text.trim() ? body.text.replace(/\r\n/g, '\n').trim().slice(0, 4000) : invoicesLib.invoiceEmailText(invoice, store.getSettings());
      try {
        const accessToken = await gmailAccessToken();
        const raw = gmailLib.buildRawReply({ to: invoice.customerEmail, subject: 'Invoice ' + invoice.ref + ' from ' + (store.getSettings().businessName || 'us'), body: text, plain: true });
        await gmailLib.sendReply(accessToken, raw, '', fetch);
      } catch (err) {
        const cur = store.getGmail();
        if (cur.tokens) store.updateGmail({ lastError: String(err.message || 'Send failed').slice(0, 180) });
        return json(res, 502, { error: 'Gmail send failed: ' + (err.message || 'unknown error') });
      }
      const now = Date.now();
      const updated = store.updateItem('invoices', id, { emailedAt: now, sentAt: invoice.sentAt || now });
      store.addActivity({ module: 'invoices', type: 'invoice_sent', itemId: id, who: updated.customerName, label: updated.ref, via: 'gmail' });
      return json(res, 200, { invoice: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'reminder') {
      if (invoice.status === 'paid') return json(res, 409, { error: 'This invoice is already paid.' });
      const body = await readBody(req);
      if (tooLong(body.text, 1500)) return json(res, 400, { error: 'Reminder is too long (max 1500 characters).' });
      const text = typeof body.text === 'string' && body.text.trim() ? body.text.replace(/\r\n/g, '\n').trim().slice(0, 1500) : invoicesLib.invoiceReminderText(invoice, store.getSettings());
      let via = 'demo';
      if (body.sendViaGmail === true) {
        const g = store.getGmail();
        if (!g.tokens || !g.tokens.refreshToken) return json(res, 409, { error: 'Reconnect Gmail in Admin -> Gmail to send this reminder (or copy it yourself).' });
        if (!EMAIL_RE.test(String(invoice.customerEmail || ''))) return json(res, 422, { error: 'This invoice has no usable customer email.' });
        try {
          const accessToken = await gmailAccessToken();
          const raw = gmailLib.buildRawReply({ to: invoice.customerEmail, subject: 'Friendly reminder: invoice ' + invoice.ref + ' from ' + (store.getSettings().businessName || 'us'), body: text, plain: true });
          await gmailLib.sendReply(accessToken, raw, '', fetch);
          via = 'gmail';
        } catch (err) {
          const cur = store.getGmail();
          if (cur.tokens) store.updateGmail({ lastError: String(err.message || 'Send failed').slice(0, 180) });
          return json(res, 502, { error: 'Gmail send failed: ' + (err.message || 'unknown error') });
        }
      }
      const updated = store.updateItem('invoices', id, { lastReminderAt: Date.now(), lastReminderVia: via });
      store.addActivity({ module: 'invoices', type: 'invoice_reminder', itemId: id, who: updated.customerName, label: updated.ref, via });
      return json(res, 200, { invoice: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'mark-paid') {
      if (invoice.status === 'paid') return json(res, 409, { error: 'This invoice is already paid.' });
      const now = Date.now();
      const updated = store.updateItem('invoices', id, { status: 'paid', paidAt: now });
      store.addActivity({ module: 'invoices', type: 'invoice_paid', itemId: id, who: updated.customerName, label: updated.ref });
      notify({ module: 'invoices', type: 'invoice_paid', itemId: updated.id, title: 'Invoice ' + updated.ref + ' paid', body: updated.customerName + ' paid ' + invoicesLib.formatMoney(updated.total, updated.currency) + '.' });
      return json(res, 200, { invoice: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'mark-unpaid') {
      if (invoice.status !== 'paid') return json(res, 409, { error: 'This invoice is not marked as paid.' });
      const updated = store.updateItem('invoices', id, { status: 'unpaid', paidAt: null });
      store.addActivity({ module: 'invoices', type: 'invoice_unpaid', itemId: id, who: updated.customerName, label: updated.ref });
      return json(res, 200, { invoice: updated, state: statePayload() });
    }
    if (method === 'POST' && action === 'review-request') {
      if (invoice.status !== 'paid') return json(res, 409, { error: 'Mark the invoice as paid first - review requests are for finished, paid jobs.' });
      const body = await readBody(req);
      const s = store.getSettings();
      const first = String(invoice.customerName || '').trim().split(/\s+/)[0] || 'there';
      const biz = s.businessName || 'us';
      const link = String(s.reviewLink || '').trim();
      const sig = s.signature || biz;
      const draft = 'Hi ' + first + ', thanks again for choosing ' + biz + '! If you have a minute, a quick Google review really helps us' + (link ? ': ' + link : '.') + ' Thank you! ' + sig;
      if (body.sent === true) {
        const now = Date.now();
        const updated = store.updateItem('invoices', id, { reviewRequestedAt: now, reviewDraft: draft });
        store.addActivity({ module: 'invoices', type: 'review_requested', itemId: id, who: updated.customerName, label: updated.ref, reply: draft });
        return json(res, 200, { invoice: updated, draft, state: statePayload() });
      }
      const updated = store.updateItem('invoices', id, { reviewDraft: draft });
      return json(res, 200, { invoice: updated, draft, state: statePayload() });
    }
    if (method === 'DELETE' && !action) {
      store.deleteItem('invoices', id);
      return json(res, 200, { ok: true, state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  /* ---------- documents ---------- */

  async function handleDocuments(req, res, method, id, action) {
    if (method === 'POST' && id === 'pdf' && !action) {
      const body = await readBody(req, 6 * 1024 * 1024);
      if (typeof body.data !== 'string' || body.data.length < 20) return json(res, 400, { error: 'No PDF data received.' });
      if (body.data.length > 6 * 1024 * 1024) return json(res, 413, { error: 'PDF is too large (max 4 MB).' });
      let buf;
      try { buf = Buffer.from(String(body.data).replace(/^data:application\/pdf;base64,/, ''), 'base64'); } catch (_) { return json(res, 400, { error: 'Invalid PDF data.' }); }
      if (buf.length < 5 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') return json(res, 400, { error: 'That file is not a PDF.' });
      const text = pdftext.extractPdfText(buf);
      if (text.length < 10) return json(res, 422, { error: 'No selectable text found in this PDF (it may be a scan or photo). Paste the text or upload a photo of it instead.' });
      return json(res, 200, { text: text.slice(0, 8000) });
    }
    if (method === 'POST' && id === 'ocr' && !action) {
      if (tooManyHits(ocrHits, 'ocr:' + clientKey(req), 20, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many photo uploads. Try again in a few minutes.' });
      const body = await readBody(req, 6 * 1024 * 1024);
      const data = typeof body.data === 'string' ? body.data : '';
      const m = data.match(/^data:image\/(png|jpe?g|webp|bmp|gif);base64,([\s\S]+)$/i);
      if (!m) return json(res, 400, { error: 'Upload a PNG, JPG, WEBP, BMP or GIF photo.' });
      if (data.length > 6 * 1024 * 1024) return json(res, 413, { error: 'Photo is too large (max 4 MB).' });
      let buf;
      try { buf = Buffer.from(m[2], 'base64'); } catch (_) { return json(res, 400, { error: 'Invalid image data.' }); }
      if (buf.length < 32) return json(res, 400, { error: 'That image looks empty.' });
      const kind = m[1].toLowerCase();
      const ext = kind === 'jpeg' ? 'jpg' : kind;
      try {
        const text = await runOcr(buf, ext);
        if (text.trim().length < 3) return json(res, 422, { error: 'No readable text found in that photo. Try a sharper, brighter photo.' });
        return json(res, 200, { text: text.slice(0, 8000) });
      } catch (err) {
        return json(res, err.status || 500, { error: err.message || 'Photo OCR failed.' });
      }
    }
    if (method === 'POST' && id === 'extract' && !action) {
      const body = await readBody(req);
      if (tooLong(body.text, 8000)) return json(res, 400, { error: 'Document text is too long (max 8,000 characters).' });
      const text = cleanStr(body.text, 8000);
      if (text.length < 10) return json(res, 400, { error: 'Paste at least a few lines of the document.' });
      const result = await extractDocument(text, store.getSettings());
      return json(res, 200, { extracted: result.extracted, source: result.source, note: result.note });
    }
    if (method === 'POST' && !id && !action) {
      const body = await readBody(req);
      if (tooLong(body.rawText, 8000)) return json(res, 400, { error: 'Document text is too long (max 8,000 characters).' });
      if (tooLong(body.title, 140)) return json(res, 400, { error: 'Title is too long (max 140 characters).' });
      if (tooLong(body.note, 160)) return json(res, 400, { error: 'Note is too long (max 160 characters).' });
      const rawText = typeof body.rawText === 'string' ? body.rawText.slice(0, 8000) : '';
      const extracted = sanitizeExtracted(body.extracted);
      if (!extracted.vendor && !extracted.ref) return json(res, 400, { error: 'Add at least a vendor or reference before saving.' });
      if (!DOC_TYPES.includes(extracted.docType)) extracted.docType = 'Other';
      if (!CURRENCIES.includes(extracted.currency)) extracted.currency = 'EUR';
      const title = cleanStr(body.title, 140) || titleFor(extracted);
      const doc = store.addItem('documents', {
        id: newId('d'), title, rawText, extracted,
        source: body.source === 'ai' ? 'ai' : 'template',
        note: cleanStr(body.note, 160), createdAt: Date.now()
      });
      store.addActivity({ module: 'documents', type: 'doc_saved', itemId: doc.id, who: extracted.vendor || title, label: extracted.docType });
      return json(res, 201, { document: doc, state: statePayload() });
    }
    if (!id) return json(res, 404, { error: 'Unknown API route.' });
    const doc = store.getItem('documents', id);
    if (!doc) return json(res, 404, { error: 'Document not found.' });
    if (method === 'DELETE' && !action) {
      store.deleteItem('documents', id);
      return json(res, 200, { ok: true, state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  /* ---------- API router ---------- */

  async function handleApi(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean);
    const method = req.method || 'GET';
    const seg = parts.slice(1);
    if (seg.length > 3) return json(res, 404, { error: 'Unknown API route.' });
    const resource = seg[0] || '';
    const rawId = seg[1] || '';
    const id = rawId ? safeDecode(rawId) : '';
    if (rawId && id === null) return json(res, 400, { error: 'Invalid id.' });
    const action = seg[2] || '';
    const route = seg.join('/');

    if (method !== 'GET' && method !== 'HEAD') {
      const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (site === 'cross-site') return json(res, 403, { error: 'Cross-site request blocked.' });
      if (req.headers.origin) {
        try {
          const o = new URL(req.headers.origin);
          if (o.host !== String(req.headers.host || '')) return json(res, 403, { error: 'Cross-origin request blocked.' });
        } catch (_) { return json(res, 403, { error: 'Bad origin.' }); }
      }
    }

    const authState = store.getAuth();
    const publicRoutes = new Set(['health', 'auth/status', 'auth/setup', 'auth/login', 'public-info', 'intake', 'pilot-apply', 'book/slots', 'book', 'webhooks/whatsapp', 'webhooks/meta', 'webhooks/twilio/voice']);
    const isPublicRoute = publicRoutes.has(route) || route.indexOf('book/ics/') === 0 || route.indexOf('quote-public/') === 0;
    const me = currentAuth(req);
    const ctx = storeCtx.getStore();
    const isDemoCtx = Boolean(ctx && ctx.demo);
    // The public demo workspace is sandboxed: no outbound requests, credentials, staff, backups or workspace wipes.
    if (isDemoCtx && /^(webhook\/|connect\/|gmail\/|gbp\/|gcal\/|sms\/|whatsapp\/|channels\/|staff|backup|workspace\/clear|workspace\/import|settings\/preset|push\/subscribe|push\/unsubscribe|push\/test)/.test(route)) {
      return json(res, 403, { error: 'That is not available in the demo workspace.' });
    }
    // Hosted / proxied instances must finish first-run setup (owner account + setup token) before the workspace API opens.
    if (!isDemoCtx && !authState.email && setupTokenRequired(req) && !isPublicRoute) return json(res, 401, { error: 'Complete first-run setup first.', setupRequired: true });
    if (authState.email && !isPublicRoute && !me.authed) return json(res, 401, { error: 'Please sign in.' });
    if (authState.email && me.authed) {
      const ownerOnly = resource === 'staff' || resource === 'backup' || route === 'workspace/clear';
      const adminOnly = ownerOnly || (method === 'PUT' && route === 'settings') || (resource === 'catalogue' && method !== 'GET') || (method === 'POST' && route === 'settings/preset') || route === 'workspace/import' || resource === 'gmail' || resource === 'connect' || resource === 'sms' || resource === 'whatsapp' || resource === 'webhook' || route === 'gcal/sync' || route === 'gcal/disconnect' || route === 'gbp/sync' || route === 'gbp/disconnect' || route === 'push/subscribe' || route === 'push/unsubscribe' || route === 'push/test';
      if (ownerOnly && me.role !== 'owner') return json(res, 403, { error: 'Only the owner can do that.' });
      if (adminOnly && me.role === 'staff') return json(res, 403, { error: 'Your role cannot change settings or integrations.' });
    }

    /* ---------- public quote signing (no login: capability link) ---------- */
    if (resource === 'quote-public') return handleQuotePublic(req, res, method, id, action);

    /* ---------- auth ---------- */
    if (method === 'GET' && route === 'auth/status') {
      const a = currentAuth(req);
      return json(res, 200, { hasAccount: a.hasAccount, authed: a.authed, email: a.email, name: a.name, role: a.role || '', id: a.id || '', setupRequired: !a.hasAccount && setupTokenRequired(req) });
    }
    if (method === 'POST' && route === 'auth/setup') {
      if (store.getAuth().email) return json(res, 409, { error: 'An account already exists. Please sign in.' });
      if (tooManyHits(loginAttempts, 'setup:' + clientKey(req), 10, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many setup attempts. Try again in a few minutes.' });
      const body = await readBody(req);
      if (store.getAuth().email) return json(res, 409, { error: 'An account already exists. Please sign in.' });
      const email = cleanStr(body.email, 120).toLowerCase();
      const name = cleanStr(body.name, 60);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'Please enter a valid email address.' });
      if (password.length < 8) return json(res, 400, { error: 'Password must be at least 8 characters.' });
      if (setupTokenRequired(req) && String(body.setupToken || '').trim() !== setupToken) return json(res, 403, { error: 'Setup token required. Use the token printed in the server console (SETUP_TOKEN).' });
      const pw = authLib.hashPassword(password);
      if (store.getAuth().email) return json(res, 409, { error: 'An account already exists. Please sign in.' });
      const updated = store.updateAuth({ email, name: name || email.split('@')[0], salt: pw.salt, hash: pw.hash, sessionSecret: crypto.randomBytes(32).toString('hex'), sessionVersion: 1, createdAt: Date.now() });
      setSessionCookie(res, updated, req);
      return json(res, 200, { ok: true, auth: { hasAccount: true, authed: true, email: updated.email, name: updated.name, role: 'owner', id: 'owner' } });
    }
    if (method === 'POST' && route === 'auth/login') {
      const a = store.getAuth();
      if (!a.email) return json(res, 400, { error: 'No account yet - create one first.' });
      const ip = clientKey(req);
      const now = Date.now();
      pruneRateMap(loginAttempts, 10 * 60 * 1000);
      const tries = (loginAttempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
      if (tries.length >= 12) return json(res, 429, { error: 'Too many sign-in attempts. Try again in a few minutes.' });
      const body = await readBody(req);
      const email = cleanStr(body.email, 120).toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';
      const user = findUserByEmail(email);
      if (!user || !authLib.verifyPassword(password, user.salt, user.hash)) {
        tries.push(now);
        loginAttempts.set(ip, tries);
        return json(res, 401, { error: 'Wrong email or password.' });
      }
      setSessionCookie(res, user, req);
      return json(res, 200, { ok: true, auth: { hasAccount: true, authed: true, email: user.email, name: user.name, role: user.role || 'owner', id: user.id || 'owner' } });
    }
    if (method === 'POST' && route === 'auth/logout') {
      const me = currentAuth(req);
      if (me.authed) bumpUserSession(userById(me.id));
      clearSessionCookie(res);
      return json(res, 200, { ok: true });
    }
    if (method === 'POST' && route === 'auth/change-password') {
      const me = currentAuth(req);
      const user = me.authed ? userById(me.id) : null;
      if (!user) return json(res, 401, { error: 'Please sign in.' });
      const body = await readBody(req);
      const current = typeof body.current === 'string' ? body.current : '';
      const next = typeof body.next === 'string' ? body.next : '';
      if (!authLib.verifyPassword(current, user.salt, user.hash)) return json(res, 400, { error: 'Current password is wrong.' });
      if (next.length < 8) return json(res, 400, { error: 'New password must be at least 8 characters.' });
      const pw = authLib.hashPassword(next);
      let updated;
      if (user.id === 'owner') updated = store.updateAuth({ salt: pw.salt, hash: pw.hash, sessionVersion: (user.sessionVersion || 1) + 1 });
      else {
        const staff = store.getStaff();
        const idx = staff.findIndex((x) => x.id === user.id);
        staff[idx].salt = pw.salt; staff[idx].hash = pw.hash; staff[idx].sessionVersion = (user.sessionVersion || 1) + 1;
        store.persist();
        updated = userById(user.id);
      }
      setSessionCookie(res, { id: user.id, sessionVersion: updated.sessionVersion || ((user.sessionVersion || 1) + 1) }, req);
      return json(res, 200, { ok: true });
    }

    /* ---------- staff accounts & roles (owner only) ---------- */
    if (method === 'GET' && route === 'staff') {
      return json(res, 200, { staff: store.getStaff().map(staffPublic) });
    }
    if (method === 'POST' && route === 'staff') {
      const body = await readBody(req);
      const name = cleanStr(body.name, 60);
      const email = cleanStr(body.email, 120).toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';
      const role = body.role === 'manager' ? 'manager' : 'staff';
      if (!name) return json(res, 400, { error: 'Please enter the staff member name.' });
      if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'Please enter a valid email address.' });
      if (password.length < 8) return json(res, 400, { error: 'Password must be at least 8 characters.' });
      if (store.getStaff().filter((s) => s.active !== false).length >= 5) return json(res, 400, { error: 'The Team plan includes up to 5 staff logins.' });
      if (findUserByEmail(email)) return json(res, 409, { error: 'That email is already used by another account.' });
      const pw = authLib.hashPassword(password);
      const item = { id: 's_' + crypto.randomUUID().slice(0, 8), name, email, role, salt: pw.salt, hash: pw.hash, sessionVersion: 1, active: true, createdAt: Date.now() };
      store.getStaff().push(item);
      store.persist();
      return json(res, 201, { staff: staffPublic(item), staffList: store.getStaff().map(staffPublic) });
    }
    if (route.indexOf('staff/') === 0 && (method === 'PUT' || method === 'DELETE')) {
      const sid = safeDecode(seg[1] || '');
      const staff = store.getStaff();
      const idx = staff.findIndex((x) => x.id === sid);
      if (idx === -1) return json(res, 404, { error: 'Staff member not found.' });
      if (method === 'DELETE') {
        staff.splice(idx, 1);
        store.persist();
        return json(res, 200, { ok: true, staffList: store.getStaff().map(staffPublic) });
      }
      const body = await readBody(req);
      if (body.name !== undefined) {
        if (typeof body.name !== 'string' || !body.name.trim()) return json(res, 400, { error: 'Name is required.' });
        staff[idx].name = cleanStr(body.name, 60);
      }
      if (body.role !== undefined) {
        if (['staff', 'manager'].indexOf(body.role) === -1) return json(res, 400, { error: 'Unknown role.' });
        staff[idx].role = body.role;
      }
      if (body.active !== undefined) {
        if (typeof body.active !== 'boolean') return json(res, 400, { error: 'Invalid active value.' });
        staff[idx].active = body.active;
        if (!body.active) staff[idx].sessionVersion = (staff[idx].sessionVersion || 1) + 1;
      }
      if (body.password !== undefined && body.password !== '') {
        if (typeof body.password !== 'string' || body.password.length < 8) return json(res, 400, { error: 'Password must be at least 8 characters.' });
        const pw = authLib.hashPassword(body.password);
        staff[idx].salt = pw.salt;
        staff[idx].hash = pw.hash;
        staff[idx].sessionVersion = (staff[idx].sessionVersion || 1) + 1;
      }
      store.persist();
      return json(res, 200, { ok: true, staffList: store.getStaff().map(staffPublic) });
    }

    /* ---------- backups ---------- */
    if (method === 'GET' && route === 'backup/list') {
      return json(res, 200, { backups: store.listBackups(), autoHours: BACKUP_HOURS });
    }
    if (method === 'POST' && route === 'backup/now') {
      const backup = store.backupNow();
      return json(res, 200, { backup, backups: store.listBackups() });
    }
    if (method === 'POST' && route === 'backup/restore') {
      const body = await readBody(req);
      if (!store.restoreBackup(body.name)) return json(res, 400, { error: 'Backup not found.' });
      ensureDrafts();
      return json(res, 200, { ok: true, state: statePayload() });
    }
    if (method === 'GET' && route === 'backup/download') {
      const f = store.getBackupFile(url.searchParams.get('name'));
      if (!f) return json(res, 404, { error: 'Backup not found.' });
      const data = fs.readFileSync(f);
      res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="' + path.basename(f) + '"', 'cache-control': 'no-store', 'content-length': data.length });
      return res.end(data);
    }

    /* ---------- public booking ---------- */
    if (method === 'GET' && route === 'book/slots') {
      const s = store.getSettings();
      return json(res, 200, {
        businessName: s.businessName || 'our business',
        services: store.getCatalogue().map((c) => ({ id: c.id, name: c.name, price: c.price })),
        currency: s.currency || 'EUR',
        slotMinutes: bookingLib.settingsOf(s).slotMinutes,
        slots: bookingLib.generateSlots(s, bookedStarts(), Date.now(), 14)
      });
    }
    if (method === 'POST' && route === 'book') {
      const body = await readBody(req);
      if (typeof body.company === 'string' && body.company.trim()) return json(res, 200, { ok: true });
      if (tooLong(body.name, 60) || tooLong(body.contact, 120)) return json(res, 400, { error: 'That detail is too long.' });
      const name = cleanStr(body.name, 60);
      const contact = cleanStr(body.contact, 120);
      if (name.length < 1) return json(res, 400, { error: 'Please enter your name.' });
      if (contact.length < 3) return json(res, 400, { error: 'Please enter a phone number or email.' });
      const startMs = Number(body.start);
      const s = store.getSettings();
      if (!bookingLib.isSlotAllowed(s, startMs, bookedStarts(), Date.now())) return json(res, 409, { error: 'That time is no longer available. Please pick another slot.' });
      if (tooManyHits(intakeHits, 'book:' + clientKey(req), 8, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many booking attempts. Please try again in a few minutes.' });
      const cat = store.getCatalogue();
      const svc = cat.find((c) => c.id === body.serviceId) || null;
      const slotMinutes = bookingLib.settingsOf(s).slotMinutes;
      const endMs = startMs + slotMinutes * 60000;
      const d = new Date(startMs);
      const label = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      const serviceName = svc ? svc.name : (String(cleanStr(body.service, 80)).replace(/[\r\n]+/g, ' ').trim() || 'Appointment');
      const booking = { start: startMs, end: endMs, service: serviceName, price: svc ? svc.price : null, uid: crypto.randomUUID(), label };
      const lead = await addLeadRecord({ name, contact, source: 'Website booking', message: 'Booked ' + serviceName + ' for ' + label, booking });
      return json(res, 201, { ok: true, booking: { start: startMs, end: endMs, label, service: serviceName, businessName: s.businessName || '', icsUrl: '/api/book/ics/' + lead.id, leadId: lead.id } });
    }
    if (method === 'GET' && route.indexOf('book/ics/') === 0) {
      const lid = safeDecode(seg[2] || '');
      const lead = lid ? store.getItem('leads', lid) : null;
      if (!lead || !lead.booking) return json(res, 404, { error: 'Booking not found.' });
      const ics = bookingLib.icsFor(lead.booking, store.getSettings());
      res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="booking.ics"', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(ics) });
      return res.end(ics);
    }

    /* ---------- WhatsApp Cloud API webhook ---------- */
    if (route === 'webhooks/whatsapp') {
      const wa = store.getWhatsapp();
      if (method === 'GET') {
        const mode = url.searchParams.get('hub.mode');
        const token = url.searchParams.get('hub.verify_token') || '';
        const challenge = url.searchParams.get('hub.challenge') || '';
        const exp = Buffer.from(String(wa.verifyToken || ''));
        const got = Buffer.from(String(token));
        if (mode === 'subscribe' && exp.length && got.length === exp.length && crypto.timingSafeEqual(got, exp)) {
          res.writeHead(200, { 'content-type': 'text/plain' });
          return res.end(challenge);
        }
        return json(res, 403, { error: 'Verification failed.' });
      }
      if (method === 'POST') {
        if (!wa.appSecret) return json(res, 403, { error: 'WhatsApp app secret not configured.' });
        const raw = await readRawBody(req);
        const sigHeader = String(req.headers['x-hub-signature-256'] || '');
        const expect = 'sha256=' + crypto.createHmac('sha256', wa.appSecret).update(raw).digest('hex');
        const a = Buffer.from(sigHeader);
        const b = Buffer.from(expect);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return json(res, 403, { error: 'Invalid signature.' });
        if (tooManyHits(intakeHits, 'wa:' + clientKey(req), 20, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many webhook calls.' });
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (_) { body = {}; }
        try {
          const entries = Array.isArray(body.entry) ? body.entry : [];
          for (const entry of entries) {
            for (const ch of (entry.changes || [])) {
              const val = ch.value || {};
              const contacts = val.contacts || [];
              for (const msg of (val.messages || [])) {
                if (!msg || msg.type !== 'text' || !msg.text || !msg.text.body) continue;
                const mid = String(msg.id || '').trim();
                if (!mid) continue;
                if (store.getCollection('leads').some((l) => l.whatsappMessageId === mid)) continue;
                const from = String(msg.from || '').trim();
                if (!from) continue;
                const c = contacts.find((x) => x.wa_id === from) || contacts[0] || {};
                const name = (c.profile && c.profile.name) || ('WhatsApp ' + from.slice(-4));
                await addLeadRecord({ name, contact: (from.charAt(0) === '+' ? from : '+' + from), source: 'WhatsApp', message: String(msg.text.body).slice(0, 1500), whatsappMessageId: mid });
              }
            }
          }
        } catch (_) {}
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('EVENT_RECEIVED');
      }
    }
    /* ---------- Meta webhook (Instagram + Facebook Messenger) ---------- */
    if (route === 'webhooks/meta') {
      const wa = store.getWhatsapp();
      if (method === 'GET') {
        const mode = url.searchParams.get('hub.mode');
        const token = url.searchParams.get('hub.verify_token') || '';
        const challenge = url.searchParams.get('hub.challenge') || '';
        const exp = Buffer.from(String(wa.verifyToken || ''));
        const got = Buffer.from(String(token));
        if (mode === 'subscribe' && exp.length && got.length === exp.length && crypto.timingSafeEqual(got, exp)) {
          res.writeHead(200, { 'content-type': 'text/plain' });
          return res.end(challenge);
        }
        return json(res, 403, { error: 'Verification failed.' });
      }
      if (method === 'POST') {
        if (!wa.appSecret) return json(res, 403, { error: 'Meta app secret not configured.' });
        const raw = await readRawBody(req);
        const sig = String(req.headers['x-hub-signature-256'] || '');
        const expect = 'sha256=' + crypto.createHmac('sha256', wa.appSecret).update(raw).digest('hex');
        const a = Buffer.from(sig);
        const b = Buffer.from(expect);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return json(res, 403, { error: 'Invalid signature.' });
        if (tooManyHits(intakeHits, 'meta:' + clientKey(req), 30, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many webhook calls.' });
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (_) { body = {}; }
        try {
          const obj = String(body.object || '');
          const src = obj === 'instagram' ? 'Instagram' : (obj === 'page' ? 'Facebook' : '');
          if (src) {
            for (const entry of (Array.isArray(body.entry) ? body.entry : [])) {
              for (const ev of (entry.messaging || [])) {
                const msg = ev && ev.message;
                if (!msg || msg.is_echo || typeof msg.text !== 'string' || !msg.text.trim()) continue;
                const mid = String(msg.mid || '').trim();
                if (!mid) continue;
                if (store.getCollection('leads').some((l) => l.metaMessageId === mid)) continue;
                const sid = String((ev.sender && ev.sender.id) || '').trim();
                if (!sid) continue;
                await addLeadRecord({ name: src + ' user', contact: src + ' ID ' + sid, source: src, message: msg.text.trim().slice(0, 1500), metaMessageId: mid });
              }
            }
          }
        } catch (_) {}
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('EVENT_RECEIVED');
      }
    }

    if (method === 'POST' && route === 'whatsapp/config') {
      const body = await readBody(req);
      if (body.clear === true) {
        store.updateWhatsapp({ appSecret: '' });
        return json(res, 200, { channels: channelsStatus() });
      }
      if (body.appSecret !== undefined) {
        if (typeof body.appSecret !== 'string') return json(res, 400, { error: 'Invalid app secret.' });
        if (tooLong(body.appSecret, 200)) return json(res, 400, { error: 'App secret is too long.' });
        const v = body.appSecret.trim();
        if (v) store.updateWhatsapp({ appSecret: v });
      }
      return json(res, 200, { channels: channelsStatus() });
    }

    /* ---------- Twilio Voice webhook: automatic missed-call text-back (never miss a call) ---------- */
    if (route === 'webhooks/twilio/voice') {
      if (method !== 'POST') return json(res, 405, { error: 'POST only.' });
      const smsCfg = store.getSms();
      if (!smsCfg.accountSid || !smsCfg.authToken || !smsCfg.from) return json(res, 403, { error: 'Twilio is not configured.' });
      const raw = await readRawBody(req);
      const params = parseFormBody(raw);
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || ((req.socket && req.socket.encrypted) ? 'https' : 'http');
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      const signedUrl = proto + '://' + host + (req.url || '/api/webhooks/twilio/voice');
      const expected = twilioSignature(smsCfg.authToken, signedUrl, params);
      const got = String(req.headers['x-twilio-signature'] || '');
      const ba = Buffer.from(got); const bb = Buffer.from(expected);
      if (!got || ba.length !== bb.length || !crypto.timingSafeEqual(ba, bb)) return json(res, 403, { error: 'Invalid Twilio signature.' });
      if (tooManyHits(intakeHits, 'twVoice:' + clientKey(req), 120, 10 * 60000)) return json(res, 429, { error: 'Too many webhook calls.' });
      const xmlHead = '<?xml version="1.0" encoding="UTF-8"?>';
      const xml = (code, inner) => { res.writeHead(code, { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store' }); res.end(xmlHead + inner); };
      const stage = String(url.searchParams.get('stage') || params.stage || '');
      const from = String(params.From || '').trim();
      const callSid = String(params.CallSid || '').trim();
      const autoOn = smsCfg.autoTextBack !== false;
      const forwardTo = String(smsCfg.forwardTo || '').trim();
      const ring = Math.max(8, Math.min(35, Number(smsCfg.ringSeconds) || 18));
      const baseUrl = proto + '://' + host;
      if (stage === 'result') {
        // Twilio calls this when <Dial> ends. "completed" = someone answered at the business; anything else is a missed call.
        const dialStatus = String(params.DialCallStatus || '').toLowerCase();
        if (autoOn && dialStatus !== 'completed' && dialStatus !== 'answered') {
          try { await handleMissedCallAuto(from, callSid, dialStatus || 'no-answer'); } catch (_) {}
        }
        return xml(200, '<Response></Response>');
      }
      if (!autoOn) {
        // Feature off: forward if configured (no auto text), otherwise simply say we missed them.
        if (forwardTo) return xml(200, '<Response><Dial timeout="' + ring + '">' + xmlEsc(forwardTo) + '</Dial></Response>');
        return xml(200, '<Response><Say>' + xmlEsc('Sorry we missed your call. Please call back or send us a message.') + '</Say><Hangup/></Response>');
      }
      if (forwardTo) {
        // Ring the owner's phone first. If nobody answers (timeout/busy/declined), Twilio posts to ?stage=result and we text the caller back.
        const action = baseUrl + '/api/webhooks/twilio/voice?stage=result';
        return xml(200, '<Response><Dial timeout="' + ring + '" action="' + xmlEsc(action) + '" method="POST">' + xmlEsc(forwardTo) + '</Dial></Response>');
      }
      // No forwarding phone: every call to this Twilio number gets an instant text-back.
      const callerOk = usableCallerPhone(from);
      let sent = false;
      if (callerOk) { try { const r = await handleMissedCallAuto(from, callSid, 'no-forward'); sent = !!(r && r.ok); } catch (_) {} }
      return xml(200, '<Response><Say>' + xmlEsc(sent ? 'Sorry we missed your call. We have just sent you a text message - reply there and we will help you right away.' : 'Sorry we missed your call. Please call back or send us a message.') + '</Say><Hangup/></Response>');
    }

    /* ---------- SMS alerts (Twilio) ---------- */
    if (method === 'POST' && route === 'sms/config') {
      const body = await readBody(req);
      if (body.clear === true) {
        store.updateSms({ accountSid: '', authToken: '', from: '', to: '', enabled: false, lastError: '' });
        return json(res, 200, { sms: smsStatus() });
      }
      const cur = store.getSms();
      const patch = {};
      for (const k of ['accountSid', 'authToken', 'from', 'to']) {
        if (body[k] !== undefined) {
          if (typeof body[k] !== 'string') return json(res, 400, { error: 'Invalid ' + k + '.' });
          if (tooLong(body[k], 200)) return json(res, 400, { error: 'That value is too long.' });
          const v = body[k].trim();
          if (!v) continue; // blank keeps the saved value
          patch[k] = v;
        }
      }
      if (body.enabled !== undefined) {
        if (typeof body.enabled !== 'boolean') return json(res, 400, { error: 'Invalid enabled value.' });
        patch.enabled = body.enabled;
      }
      if (body.autoTextBack !== undefined) {
        if (typeof body.autoTextBack !== 'boolean') return json(res, 400, { error: 'Invalid autoTextBack value.' });
        patch.autoTextBack = body.autoTextBack;
      }
      if (body.forwardTo !== undefined) {
        if (typeof body.forwardTo !== 'string') return json(res, 400, { error: 'Invalid forwarding number.' });
        if (tooLong(body.forwardTo, 40)) return json(res, 400, { error: 'That forwarding number is too long.' });
        const fw = body.forwardTo.trim();
        if (fw && fw.replace(/[^\d]/g, '').length < 7) return json(res, 400, { error: 'Enter a valid phone number to ring first (at least 7 digits) or leave it blank.' });
        patch.forwardTo = fw;
      }
      if (body.missedText !== undefined) {
        if (typeof body.missedText !== 'string') return json(res, 400, { error: 'Invalid missed-call message.' });
        if (tooLong(body.missedText, 320)) return json(res, 400, { error: 'Keep the text-back message to 320 characters or fewer.' });
        patch.missedText = body.missedText.replace(/\r\n/g, '\n').trim().slice(0, 320);
      }
      if (body.ringSeconds !== undefined) {
        const rn = Number(body.ringSeconds);
        if (!Number.isFinite(rn) || rn < 8 || rn > 35) return json(res, 400, { error: 'Ring time must be between 8 and 35 seconds.' });
        patch.ringSeconds = Math.round(rn);
      }
      if (body.cooldownHours !== undefined) {
        const ch = Number(body.cooldownHours);
        if (!Number.isFinite(ch) || ch < 1 || ch > 72) return json(res, 400, { error: 'Cooldown must be between 1 and 72 hours.' });
        patch.cooldownHours = Math.round(ch);
      }
      const next = Object.assign({}, cur, patch);
      if (patch.enabled === true && !(next.accountSid && next.authToken && next.from && next.to)) {
        return json(res, 400, { error: 'Save the Twilio Account SID, Auth token, From and To numbers first.' });
      }
      store.updateSms(patch);
      return json(res, 200, { sms: smsStatus() });
    }
    if (method === 'POST' && route === 'sms/test') {
      const st = store.getSms();
      if (!st.accountSid || !st.authToken || !st.from || !st.to) return json(res, 400, { error: 'Save Twilio Account SID, Auth token, From and To numbers first.' });
      const r = await sendSms('LilanHQ test alert - SMS alerts are working.');
      if (!r.ok) return json(res, 502, { error: 'SMS failed: ' + (r.error || 'unknown error'), sms: smsStatus() });
      return json(res, 200, { ok: true, sms: smsStatus() });
    }

    /* ---------- Web Push (PWA) ---------- */
    if (method === 'GET' && route === 'push/key') {
      const k = pushKeys();
      return json(res, 200, { publicKey: k.publicKey, devices: (store.getPush().subscriptions || []).length });
    }
    if (method === 'POST' && route === 'push/subscribe') {
      const body = await readBody(req);
      const sub = body.subscription || {};
      if (!sub.endpoint || typeof sub.endpoint !== 'string' || !/^https?:\/\//i.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return json(res, 400, { error: 'Invalid push subscription.' });
      if (tooLong(sub.endpoint, 600) || tooLong(sub.keys.p256dh, 200) || tooLong(sub.keys.auth, 200)) return json(res, 400, { error: 'Subscription is too long.' });
      const p = store.getPush();
      const list = Array.isArray(p.subscriptions) ? p.subscriptions.slice() : [];
      const item = { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, addedAt: Date.now() };
      const idx = list.findIndex((x) => x.endpoint === item.endpoint);
      if (idx >= 0) list[idx] = item; else list.push(item);
      store.updatePush({ subscriptions: list.slice(-20) });
      return json(res, 200, { ok: true, devices: store.getPush().subscriptions.length });
    }
    if (method === 'POST' && route === 'push/unsubscribe') {
      const body = await readBody(req);
      const p = store.getPush();
      const list = (p.subscriptions || []).filter((x) => x.endpoint !== body.endpoint);
      store.updatePush({ subscriptions: list });
      return json(res, 200, { ok: true, devices: list.length });
    }
    if (method === 'POST' && route === 'push/test') {
      const r = await pushToAll({ title: 'LilanHQ test alert', body: 'Push notifications are working on this device.', module: 'today', url: '/app' });
      return json(res, 200, { ok: r.sent > 0, sent: r.sent, removed: r.removed });
    }

    /* ---------- outbound webhook (Zapier / Make / n8n) ---------- */
    if (method === 'POST' && route === 'webhook/config') {
      const body = await readBody(req);
      if (body.clear === true) {
        store.updateWebhook({ url: '', enabled: false, lastError: '' });
        return json(res, 200, { webhook: webhookStatus() });
      }
      const patch = {};
      if (body.url !== undefined) {
        if (typeof body.url !== 'string') return json(res, 400, { error: 'Invalid webhook URL.' });
        const u = body.url.trim();
        if (u && !/^https?:\/\/\S+$/i.test(u)) return json(res, 400, { error: 'Webhook URL must start with http:// or https://.' });
        if (tooLong(u, 500)) return json(res, 400, { error: 'Webhook URL is too long.' });
        if (u) {
          try { netLib.checkPublicUrlLiteral(u); } catch (err) { return json(res, 400, { error: err.message }); }
        }
        patch.url = u;
      }
      if (body.enabled !== undefined) {
        if (typeof body.enabled !== 'boolean') return json(res, 400, { error: 'Invalid enabled value.' });
        patch.enabled = body.enabled;
      }
      store.updateWebhook(patch);
      return json(res, 200, { webhook: webhookStatus() });
    }
    if (method === 'POST' && route === 'webhook/test') {
      if (!store.getWebhook().url) return json(res, 400, { error: 'Save a webhook URL first.' });
      const r = await sendWebhook({ event: 'test', title: 'LilanHQ test webhook', body: 'Webhooks are working.', module: 'today', at: Date.now() });
      if (!r.ok) return json(res, 502, { error: 'Webhook failed: ' + (r.error || 'unknown error'), webhook: webhookStatus() });
      return json(res, 200, { ok: true, webhook: webhookStatus() });
    }

    if (method === 'GET' && route === 'health') {
      const s = store.getSettings();
      const st = stateSync.enabled ? stateSync.status() : { enabled: false };
      const syncInfo = { enabled: !!st.enabled, encrypted: !!st.encrypted, paused: !!st.paused, pending: !!st.pending, lastPushAt: st.lastPushAt || 0, lastPullAt: st.lastPullAt || 0, lastError: st.lastError || '' };
      return json(res, 200, { ok: true, app: 'lilanhq', mode: s.aiKey ? 'ai' : 'template', modules: ['reviews', 'emails', 'leads', 'quotes', 'documents'], time: Date.now(), stateSync: syncInfo });
    }
    if (method === 'GET' && route === 'public-info') {
      const s = store.getSettings();
      return json(res, 200, { businessName: s.businessName || 'our business', phone: s.phone || '', logo: s.logo || '' });
    }
    if (method === 'POST' && route === 'pilot-apply') {
      const body = await readBody(req);
      if (typeof body.company === 'string' && body.company.trim()) return json(res, 200, { ok: true });
      if (tooManyHits(intakeHits, 'pilot:' + clientKey(req), 5, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many applications from this connection. Please try again in a few minutes.' });
      const lim = { name: 80, businessName: 80, contact: 140, trade: 80, customTrade: 80, email: 120, phone: 40, area: 80, services: 1200, reviewLink: 300, hours: 200, message: 600 };
      for (const k of Object.keys(lim)) if (tooLong(body[k], lim[k])) return json(res, 400, { error: 'One of the fields is too long (max ' + lim[k] + ' characters).' });
      const name = cleanStr(body.name, 80);
      const businessName = cleanStr(body.businessName, 80);
      // Short form (3 fields): one contact field that is either a WhatsApp/phone number or an email.
      // Older clients / full forms may still send email + phone + services etc. separately - keep accepting those.
      const rawContact = cleanStr(body.contact, 140);
      const email = cleanStr(body.email, 120).toLowerCase();
      const phone = cleanStr(body.phone, 40);
      if (name.length < 1) return json(res, 400, { error: 'Please enter your name.' });
      if (businessName.length < 1) return json(res, 400, { error: 'Please enter your business name.' });
      let leadContact = '';
      let contactLabel = '';
      if (rawContact) {
        const contactIsEmail = EMAIL_RE.test(rawContact);
        const contactIsPhone = rawContact.replace(/[^\d]/g, '').length >= 5;
        if (!contactIsEmail && !contactIsPhone) return json(res, 400, { error: 'Please enter a WhatsApp number or email address so I can reply.' });
        leadContact = contactIsEmail ? rawContact.toLowerCase() : rawContact;
        contactLabel = contactIsEmail ? 'Email' : 'Phone / WhatsApp';
      } else if (body.contact !== undefined || (!email && !phone)) {
        return json(res, 400, { error: 'Please enter a WhatsApp number or email address so I can reply.' });
      } else {
        if (!EMAIL_RE.test(email)) return json(res, 400, { error: 'Please enter a valid email address.' });
        if (phone.length < 5) return json(res, 400, { error: 'Please enter a phone or WhatsApp number.' });
        leadContact = email;
      }
      let trade = cleanStr(body.trade, 80);
      const customTrade = cleanStr(body.customTrade, 80);
      if ((!trade || trade.toLowerCase() === 'other') && customTrade) trade = customTrade;
      const area = cleanStr(body.area, 80);
      const services = String(body.services || '').replace(/\r\n/g, '\n').trim().slice(0, 1200);
      const reviewLink = cleanStr(body.reviewLink, 300);
      const hours = cleanStr(body.hours, 200);
      const message = cleanStr(body.message, 600);
      const lines = [
        'Pilot application from ' + name + ' (' + businessName + ')',
        rawContact ? (contactLabel + ': ' + leadContact) : 'Email: ' + email,
        !rawContact && phone ? 'Phone / WhatsApp: ' + phone : '',
        trade ? 'Trade: ' + trade : '',
        area ? 'Area: ' + area : '',
        services ? 'Services & prices:\n' + services : '',
        reviewLink ? 'Review link: ' + reviewLink : '',
        hours ? 'Booking hours: ' + hours : '',
        message ? 'Notes: ' + message : ''
      ].filter(Boolean);
      const lead = await addLeadRecord({ name: businessName, contact: leadContact, source: 'Pilot application', message: lines.join('\n') });
      return json(res, 201, { ok: true, leadId: lead.id });
    }
    if (method === 'POST' && route === 'intake') {
      const body = await readBody(req);
      if (typeof body.company === 'string' && body.company.trim()) return json(res, 200, { ok: true });
      if (tooLong(body.name, 60)) return json(res, 400, { error: 'Name is too long.' });
      if (tooLong(body.contact, 120)) return json(res, 400, { error: 'Contact is too long.' });
      if (tooLong(body.message, 1500)) return json(res, 400, { error: 'Message is too long.' });
      const name = cleanStr(body.name, 60);
      const contact = cleanStr(body.contact, 120);
      const message = cleanStr(body.message, 1500);
      if (name.length < 1) return json(res, 400, { error: 'Please enter your name.' });
      if (contact.length < 3) return json(res, 400, { error: 'Please enter a phone number or email.' });
      if (message.length < 2) return json(res, 400, { error: 'Please tell us how we can help.' });
      if (tooManyHits(intakeHits, clientKey(req), 8, 10 * 60 * 1000)) return json(res, 429, { error: 'Too many enquiries sent. Please try again in a few minutes.' });
      await addLeadRecord({ name, contact, source: 'Website form', message });
      return json(res, 201, { ok: true });
    }
    if (method === 'GET' && route === 'events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no'
      });
      res.write('retry: 3000\nevent: hello\ndata: {"ok":true}\n\n');
      sseClients.add(res);
      const hb = setInterval(function () { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
      if (hb.unref) hb.unref();
      const cleanup = function () { clearInterval(hb); sseClients.delete(res); };
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }
    /* ---------- Google Business Profile (reviews) ---------- */
    if (method === 'POST' && route === 'gbp/sync') {
      try {
        const r = await syncGbp();
        return json(res, 200, { imported: r.imported, total: r.total, gbp: gbpStatus(), state: statePayload() });
      } catch (err) {
        return json(res, err.status || 502, { error: 'Google Business Profile sync failed: ' + (err.message || 'unknown error'), gbp: gbpStatus() });
      }
    }
    if (method === 'POST' && route === 'gbp/disconnect') {
      const gb = store.getGbp();
      if (gb.tokens) await gmailLib.revokeToken(gb.tokens.refreshToken || gb.tokens.accessToken, fetch);
      store.updateGbp({ tokens: null, lastError: '', oauthState: '', oauthStateAt: 0, accountName: '', locationName: '' });
      return json(res, 200, { gbp: gbpStatus(), state: statePayload() });
    }

    /* ---------- Google Calendar & manual appointments ---------- */
    if (method === 'GET' && route === 'gcal/events') {
      const gc = store.getGcal();
      if (!gc.tokens || !gc.tokens.refreshToken) return json(res, 200, { connected: false, events: [] });
      try {
        const accessToken = await gcalAccessToken();
        const from = Number(url.searchParams.get('from')) || (Date.now() - 7 * 86400000);
        const to = Number(url.searchParams.get('to')) || (Date.now() + 60 * 86400000);
        const items = await gcalLib.listEvents(accessToken, gc.calendarId || 'primary', new Date(from).toISOString(), new Date(to).toISOString(), fetch);
        return json(res, 200, { connected: true, events: items.map(gcalLib.fromGoogleEvent) });
      } catch (err) {
        return json(res, 502, { connected: true, events: [], error: String(err.message || 'Google Calendar fetch failed') });
      }
    }
    if (method === 'POST' && route === 'gcal/sync') {
      try {
        const r = await syncGcal();
        return json(res, 200, { pushed: r.pushed, gcal: gcalStatus(), state: statePayload() });
      } catch (err) {
        return json(res, err.status || 502, { error: 'Google Calendar sync failed: ' + (err.message || 'unknown error'), gcal: gcalStatus() });
      }
    }
    if (method === 'POST' && route === 'gcal/disconnect') {
      const gc = store.getGcal();
      if (gc.tokens) await gmailLib.revokeToken(gc.tokens.refreshToken || gc.tokens.accessToken, fetch);
      store.updateGcal({ tokens: null, lastError: '', oauthState: '', oauthStateAt: 0 });
      return json(res, 200, { gcal: gcalStatus(), state: statePayload() });
    }
    if (method === 'POST' && route === 'calendar/appointments') {
      const body = await readBody(req);
      if (tooLong(body.name, 60) || tooLong(body.contact, 120)) return json(res, 400, { error: 'That detail is too long.' });
      const name = cleanStr(body.name, 60);
      const contact = cleanStr(body.contact, 120);
      if (!name) return json(res, 400, { error: 'Please enter the customer name.' });
      if (contact.length < 3) return json(res, 400, { error: 'Please enter a phone or email.' });
      const startMs = Number(body.start);
      if (!Number.isFinite(startMs) || startMs < Date.now() - 5 * 60000) return json(res, 400, { error: 'Pick a future date and time.' });
      const s = store.getSettings();
      const cat = store.getCatalogue();
      const svc = cat.find((c) => c.id === body.serviceId) || null;
      const minutes = Math.max(15, Math.min(480, Number(body.minutes) || bookingLib.settingsOf(s).slotMinutes));
      const endMs = startMs + minutes * 60000;
      const d = new Date(startMs);
      const label = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      const serviceName = svc ? svc.name : 'Appointment';
      const booking = { start: startMs, end: endMs, service: serviceName, price: svc ? svc.price : null, uid: crypto.randomUUID(), label };
      const lead = await addLeadRecord({ name, contact, source: 'Manual', message: 'Appointment: ' + serviceName + ' on ' + label, booking });
      return json(res, 201, { lead, state: statePayload() });
    }

    if (method === 'POST' && route === 'settings/preset') {
      const body = await readBody(req);
      const tradeKey = String(body.trade || '');
      const p = Object.prototype.hasOwnProperty.call(PRESETS, tradeKey) ? PRESETS[tradeKey] : null;
      if (!p) return json(res, 400, { error: 'Unknown trade preset.' });
      // Only a brand-new install (setup wizard not finished yet) may swap the sample inbox for trade samples;
      // an existing business applying a preset keeps all its leads, quotes and emails.
      const fresh = store.getSettings().onboardingDone === false;
      store.applyPreset(p, body.resetSamples === true && fresh);
      ensureDrafts();
      return json(res, 200, { ok: true, settings: store.publicSettings(), state: statePayload() });
    }
    if (method === 'GET' && route === 'state') return json(res, 200, statePayload());
    if (method === 'POST' && route === 'gmail/config') {
      const body = await readBody(req);
      if (body.clear === true) {
        store.updateGmail({ clientId: '', clientSecret: '', redirectUri: '', tokens: null, lastError: '', oauthState: '', oauthStateAt: 0 });
        return json(res, 200, { gmail: gmailStatus() });
      }
      const patch = {};
      if (typeof body.clientId === 'string') {
        if (tooLong(body.clientId, 200)) return json(res, 400, { error: 'Client ID is too long.' });
        patch.clientId = body.clientId.trim();
      }
      if (typeof body.clientSecret === 'string' && body.clientSecret.trim()) {
        if (tooLong(body.clientSecret, 200)) return json(res, 400, { error: 'Client secret is too long.' });
        patch.clientSecret = body.clientSecret.trim();
      }
      if (typeof body.redirectUri === 'string') {
        const ru = body.redirectUri.trim();
        if (ru && !(/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(ru) || /^https:\/\/[^\s]+$/i.test(ru))) return json(res, 400, { error: 'Redirect URI must be a local http://localhost / http://127.0.0.1 address or an https:// URL.' });
        if (tooLong(ru, 300)) return json(res, 400, { error: 'Redirect URI is too long.' });
        patch.redirectUri = ru;
      }
      if (body.clientId !== undefined && typeof body.clientId !== 'string') return json(res, 400, { error: 'Invalid Client ID.' });
      if (body.clientSecret !== undefined && typeof body.clientSecret !== 'string') return json(res, 400, { error: 'Invalid Client secret.' });
      if (body.redirectUri !== undefined && typeof body.redirectUri !== 'string') return json(res, 400, { error: 'Invalid Redirect URI.' });
      store.updateGmail(patch);
      return json(res, 200, { gmail: gmailStatus() });
    }
    if (method === 'GET' && route === 'connect/gmail/start') {
      return startGmailOAuth(req, res);
    }
    if (method === 'GET' && route === 'connect/gcal/start') {
      return startGcalOAuth(req, res);
    }
    if (method === 'GET' && route === 'connect/gbp/start') {
      return startGbpOAuth(req, res);
    }
    if (method === 'GET' && route === 'connect/gmail/callback') {
      const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      const loopbackCb = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqHost);
      let backBase = '';
      if (loopbackCb) {
        let fbPort = process.env.PORT || 8899;
        try { const a = server.address(); if (a && a.port) fbPort = a.port; } catch (_) {}
        const backHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqHost) ? reqHost : ('127.0.0.1:' + fbPort);
        backBase = 'http://' + backHost;
      } else {
        const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'https';
        backBase = proto + '://' + reqHost;
      }
      const result = await completeGoogleOAuth(url.searchParams, backBase);
      return html(res, result.ok ? 200 : 400, oauthResultHtml(result.ok, result.ok ? 'You can close this tab and return to LilanHQ. Connected as' : (result.message || 'Something went wrong.'), result.email || '', backBase));
    }
    if (method === 'POST' && route === 'gmail/sync') {
      try {
        const result = await syncGmail();
        return json(res, 200, { imported: result.imported, importedLeads: result.importedLeads || 0, skipped: result.skipped || 0, checked: result.checked, gmail: gmailStatus(), state: statePayload() });
      } catch (err) {
        return json(res, err.status || 502, { error: 'Gmail sync failed: ' + (err.message || 'unknown error'), gmail: gmailStatus() });
      }
    }
    if (method === 'POST' && route === 'gmail/disconnect') {
      const g = store.getGmail();
      if (g.tokens) await gmailLib.revokeToken(g.tokens.refreshToken || g.tokens.accessToken, fetch);
      store.updateGmail({ tokens: null, lastError: '', oauthState: '', oauthStateAt: 0 });
      return json(res, 200, { gmail: gmailStatus(), state: statePayload() });
    }
    if (method === 'GET' && route === 'notifications') {
      const list = store.getNotifications().slice(0, 50);
      return json(res, 200, { notifications: list, unread: list.filter((n) => !n.read).length });
    }
    if (method === 'POST' && route === 'notifications/read') {
      const body = await readBody(req);
      if (body.ids !== undefined && !Array.isArray(body.ids)) return json(res, 400, { error: 'ids must be an array.' });
      store.markNotificationsRead(body.all === true ? null : body.ids);
      const list = store.getNotifications().slice(0, 50);
      return json(res, 200, { notifications: list, unread: list.filter((n) => !n.read).length });
    }

    if (resource === 'reviews') return handleReviews(req, res, method, id, action);
    if (resource === 'emails') return handleEmails(req, res, method, id, action);
    if (resource === 'leads') return handleLeads(req, res, method, id, action);
    if (resource === 'quotes') return handleQuotes(req, res, method, id, action);
    if (resource === 'invoices') return handleInvoices(req, res, method, id, action);
    if (resource === 'reminders') return handleReminders(req, res, method, id, action);
    if (resource === 'documents') return handleDocuments(req, res, method, id, action);

    if (resource === 'catalogue') {
      if (method === 'POST' && !id) {
        const body = await readBody(req);
        if (tooLong(body.name, 80)) return json(res, 400, { error: 'Service name is too long (max 80 characters).' });
        const name = cleanStr(body.name, 80);
        const price = body.price;
        if (name.length < 1) return json(res, 400, { error: 'Please enter a service name.' });
        if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 100000) return json(res, 400, { error: 'Price must be a number between 0 and 100000.' });
        const item = store.addCatalogueItem(name, round2(price));
        return json(res, 201, { item, state: statePayload() });
      }
      if (method === 'PUT' && !id && !action) {
        const body = await readBody(req);
        if (!Array.isArray(body.items)) return json(res, 400, { error: 'Send a list of services.' });
        if (body.items.length > 40) return json(res, 400, { error: 'A price list can hold at most 40 services.' });
        const items = [];
        for (const it of body.items) {
          if (!it || typeof it !== 'object') return json(res, 400, { error: 'Invalid service row.' });
          const name = cleanStr(it.name, 80);
          const price = it.price;
          if (name.length < 1) return json(res, 400, { error: 'Every service needs a name.' });
          if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 100000) return json(res, 400, { error: 'Price must be a number between 0 and 100000.' });
          items.push({ name, price: round2(price) });
        }
        store.replaceCatalogue(items);
        return json(res, 200, { catalogue: store.getCatalogue(), state: statePayload() });
      }
      if ((method === 'PUT' || method === 'PATCH') && id && !action) {
        const body = await readBody(req);
        const patch = {};
        if (body.name !== undefined) {
          if (tooLong(body.name, 80)) return json(res, 400, { error: 'Service name is too long (max 80 characters).' });
          const name = cleanStr(body.name, 80);
          if (!name) return json(res, 400, { error: 'Please enter a service name.' });
          patch.name = name;
        }
        if (body.price !== undefined) {
          if (typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price < 0 || body.price > 100000) return json(res, 400, { error: 'Price must be a number between 0 and 100000.' });
          patch.price = round2(body.price);
        }
        if (!Object.keys(patch).length) return json(res, 400, { error: 'Nothing to update.' });
        const item = store.updateCatalogueItem(id, patch);
        if (!item) return json(res, 404, { error: 'Service not found.' });
        return json(res, 200, { item, catalogue: store.getCatalogue(), state: statePayload() });
      }
      if (method === 'DELETE' && id && !action) {
        const ok = store.deleteCatalogueItem(id);
        if (!ok) return json(res, 404, { error: 'Service not found.' });
        return json(res, 200, { ok: true, state: statePayload() });
      }
    }

    if (method === 'PUT' && route === 'settings') {
      const body = await readBody(req);
      if (isDemoCtx) { delete body.aiKey; delete body.aiBaseUrl; delete body.clearAiKey; delete body.aiProvider; }
      if (body.logo !== undefined) {
        if (typeof body.logo !== 'string') return json(res, 400, { error: 'Invalid logo.' });
        if (body.logo.length > 400000) return json(res, 400, { error: 'Logo image is too large (max about 300 KB).' });
        if (body.logo && !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(body.logo)) return json(res, 400, { error: 'Logo must be a PNG, JPG or WEBP image.' });
      }
      const strKeys = ['businessName', 'phone', 'tone', 'signature', 'rules', 'model', 'aiKey', 'businessEmail', 'address', 'currency', 'accent'];
      for (const k of strKeys) {
        if (body[k] !== undefined && typeof body[k] !== 'string') return json(res, 400, { error: 'Invalid value for ' + k + '.' });
      }
      if (body.clearAiKey !== undefined && typeof body.clearAiKey !== 'boolean') return json(res, 400, { error: 'Invalid value for clearAiKey.' });
      if (body.gmailLeads !== undefined && typeof body.gmailLeads !== 'boolean') return json(res, 400, { error: 'Invalid value for gmailLeads.' });
      if (body.gmailAutoSync !== undefined && typeof body.gmailAutoSync !== 'boolean') return json(res, 400, { error: 'Invalid value for gmailAutoSync.' });
      if (body.onboardingDone !== undefined && typeof body.onboardingDone !== 'boolean') return json(res, 400, { error: 'Invalid value for onboardingDone.' });
      if (body.linksShared !== undefined && typeof body.linksShared !== 'boolean') return json(res, 400, { error: 'Invalid value for linksShared.' });
      if (body.aiProvider !== undefined && (typeof body.aiProvider !== 'string' || aiLib.PROVIDER_IDS.indexOf(body.aiProvider.trim()) === -1)) return json(res, 400, { error: 'Unknown AI provider.' });
      if (body.aiBaseUrl !== undefined && typeof body.aiBaseUrl !== 'string') return json(res, 400, { error: 'Invalid AI base URL.' });
      if (typeof body.aiBaseUrl === 'string' && body.aiBaseUrl.trim() && !/^https?:\/\/\S+$/i.test(body.aiBaseUrl.trim())) return json(res, 400, { error: 'AI base URL must start with http:// or https://.' });
      if (typeof body.aiBaseUrl === 'string' && body.aiBaseUrl.trim().length > 300) return json(res, 400, { error: 'AI base URL is too long (max 300 characters).' });
      if (typeof body.aiBaseUrl === 'string' && body.aiBaseUrl.trim()) {
        try { netLib.checkPublicUrlLiteral(body.aiBaseUrl.trim()); } catch (err) { return json(res, 400, { error: err.message }); }
      }
      if (typeof body.tone === 'string' && !TONE_SET.has(body.tone.trim())) return json(res, 400, { error: 'Unknown tone of voice.' });
      if (typeof body.accent === 'string' && ['blue', 'violet', 'emerald', 'rose', 'amber'].indexOf(body.accent.trim()) === -1) return json(res, 400, { error: 'Unknown accent colour.' });
      if (typeof body.businessName === 'string' && !body.businessName.trim()) return json(res, 400, { error: 'Business name is required.' });
      const limits = { businessName: 80, phone: 40, signature: 80, rules: 1200, model: 60, aiKey: 200, businessEmail: 120, address: 160, reviewLink: 300 };
      for (const k of Object.keys(limits)) {
        if (tooLong(body[k], limits[k])) return json(res, 400, { error: 'That setting is too long (max ' + limits[k] + ' characters).' });
      }
      if (typeof body.businessEmail === 'string' && body.businessEmail.trim() && !EMAIL_RE.test(body.businessEmail.trim())) return json(res, 400, { error: 'Please enter a valid business email.' });
      if (typeof body.currency === 'string' && ['EUR', 'USD', 'GBP'].indexOf(body.currency) === -1) return json(res, 400, { error: 'Unknown currency.' });
      for (const k of ['quoteValidDays', 'followUpDays']) {
        if (body[k] !== undefined && (typeof body[k] !== 'number' || !Number.isInteger(body[k]))) return json(res, 400, { error: 'Invalid value for ' + k + '.' });
      }
      if (body.quoteValidDays !== undefined && (body.quoteValidDays < 1 || body.quoteValidDays > 60)) return json(res, 400, { error: 'Quote validity must be between 1 and 60 days.' });
      if (body.followUpDays !== undefined && (body.followUpDays < 1 || body.followUpDays > 30)) return json(res, 400, { error: 'Follow-up reminder must be between 1 and 30 days.' });
      const hhmmRe = /^([01]?\d|2[0-3]):[0-5]\d$/;
      if (typeof body.bookingStart === 'string' && !hhmmRe.test(body.bookingStart.trim())) return json(res, 400, { error: 'Booking start time must look like 09:00.' });
      if (typeof body.bookingEnd === 'string' && !hhmmRe.test(body.bookingEnd.trim())) return json(res, 400, { error: 'Booking end time must look like 17:00.' });
      if (typeof body.bookingDays === 'string') {
        const ds = body.bookingDays.split(',').map((x) => x.trim()).filter(Boolean);
        if (!ds.length || ds.some((x) => !/^[0-6]$/.test(x))) return json(res, 400, { error: 'Booking days must be a list like 1,2,3,4,5.' });
      }
      if (body.bookingSlotMinutes !== undefined && [15, 30, 45, 60, 90, 120].indexOf(body.bookingSlotMinutes) === -1) return json(res, 400, { error: 'Booking slot length is not supported.' });
      if (body.bookingLeadHours !== undefined && (typeof body.bookingLeadHours !== 'number' || !Number.isInteger(body.bookingLeadHours) || body.bookingLeadHours < 0 || body.bookingLeadHours > 168)) return json(res, 400, { error: 'Booking notice must be a whole number of hours from 0 to 168.' });
      if (typeof body.instagram === 'string' && body.instagram.trim().length > 60) return json(res, 400, { error: 'Instagram handle is too long.' });
      if (typeof body.facebookPage === 'string' && body.facebookPage.trim().length > 80) return json(res, 400, { error: 'Facebook page name is too long.' });
      if (typeof body.reviewLink === 'string' && body.reviewLink.trim() && !/^https?:\/\/\S+$/i.test(body.reviewLink.trim())) return json(res, 400, { error: 'Review link must start with http:// or https://.' });
      if (typeof body.paymentLink === 'string' && body.paymentLink.trim() && !/^https?:\/\/\S+$/i.test(body.paymentLink.trim())) return json(res, 400, { error: 'Payment link must start with http:// or https://.' });
      if (typeof body.paymentLink === 'string' && body.paymentLink.trim().length > 300) return json(res, 400, { error: 'Payment link is too long (max 300 characters).' });
      if (body.depositPercent !== undefined && (typeof body.depositPercent !== 'number' || !Number.isInteger(body.depositPercent) || body.depositPercent < 0 || body.depositPercent > 100)) return json(res, 400, { error: 'Deposit must be a whole percentage from 0 to 100.' });
      const prevSettings = store.getSettings();
      const patch = sanitizeSettingsPatch(body);
      // Switching provider without pasting a new key: the saved key belongs to the old provider, so clear it.
      if (patch.aiProvider && patch.aiProvider !== (prevSettings.aiProvider || 'gemini') && !patch.aiKey) patch.aiKey = '';
      const candidate = Object.assign({}, prevSettings, patch);
      if (candidate.aiProvider === 'custom' && !String(candidate.model || '').trim()) return json(res, 400, { error: 'Enter the model name for your custom AI provider.' });
      const bcfg = bookingLib.settingsOf(candidate);
      if (bcfg.end <= bcfg.start) return json(res, 400, { error: 'Booking close time must be after booking open time.' });
      if (bcfg.end - bcfg.start < bcfg.slotMinutes) return json(res, 400, { error: 'Booking window is shorter than one slot.' });
      store.updateSettings(patch);
      return json(res, 200, { settings: store.publicSettings(), state: statePayload() });
    }
    if (method === 'POST' && route === 'demo/reset') {
      if (isDemoCtx) resetDemoStore(store, demoStoreTrade.get(ctx && ctx.store) || 'plumber');
      else store.resetDemo();
      ensureDrafts();
      return json(res, 200, { state: statePayload() });
    }
    if (method === 'POST' && route === 'workspace/clear') {
      store.clearWorkspace();
      return json(res, 200, { state: statePayload() });
    }
    if (method === 'POST' && route === 'workspace/import') {
      const body = await readBody(req, 4 * 1024 * 1024);
      try {
        store.importWorkspace(body.data !== undefined ? body.data : body);
      } catch (err) {
        return json(res, err.status || 400, { error: err.message || 'Could not import that workspace file.' });
      }
      ensureDrafts();
      return json(res, 200, { state: statePayload() });
    }
    return json(res, 404, { error: 'Unknown API route.' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const embeddable = url.pathname === '/enquiry' || url.pathname === '/book';
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'same-origin');
      res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
      res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors " + (embeddable ? '*' : "'none'"));
      if (!embeddable) res.setHeader('x-frame-options', 'DENY');
      if (String(req.headers['x-forwarded-proto'] || '') === 'https' || req.socket.encrypted) res.setHeader('strict-transport-security', 'max-age=15552000');
      if (url.pathname.startsWith('/api/')) {
        const isDemo = req.headers['x-lhq-demo'] === '1' || url.searchParams.get('demo') === '1';
        if (isDemo) {
          const sid = String(parseCookies(req).lhq_demo_sid || '');
          const dStore = demoStoreFor(sid);
          return await storeCtx.run({ store: dStore, demo: true }, () => handleApi(req, res, url));
        }
        return await handleApi(req, res, url);
      }
      if (req.method === 'GET' && url.pathname.startsWith('/quote/')) {
        const qid = safeDecode(url.pathname.slice('/quote/'.length).replace(/\/+$/, ''));
        const qStore = url.searchParams.get('demo') === '1' ? demoStoreFor(String(parseCookies(req).lhq_demo_sid || '')) : store;
        const quote = qid ? qStore.getItem('quotes', qid) : null;
        if (!quote) return html(res, 404, '<!doctype html><meta charset="utf-8"><title>Quote not found</title><body style="font-family:system-ui;padding:40px"><h1>Quote not found</h1><p><a href="/app#quotes">Back to dashboard</a></p></body>');
        return html(res, 200, quoteDocumentHtml(quote, qStore.getSettings()));
      }
      if (req.method === 'GET' && url.pathname.startsWith('/invoice/')) {
        const iid = safeDecode(url.pathname.slice('/invoice/'.length).replace(/\/+$/, ''));
        const iStore = url.searchParams.get('demo') === '1' ? demoStoreFor(String(parseCookies(req).lhq_demo_sid || '')) : store;
        const invoice = iid ? iStore.getItem('invoices', iid) : null;
        if (!invoice) return html(res, 404, '<!doctype html><meta charset="utf-8"><title>Invoice not found</title><body style="font-family:system-ui;padding:40px"><h1>Invoice not found</h1><p><a href="/app#invoices">Back to dashboard</a></p></body>');
        return html(res, 200, invoicesLib.invoiceDocumentHtml(invoice, iStore.getSettings()));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Method not allowed');
        return;
      }
      if (url.pathname === '/demo' || url.pathname === '/demo/') {
        let sid = String(parseCookies(req).lhq_demo_sid || '');
        if (!/^[a-f0-9]{8,32}$/.test(sid)) sid = crypto.randomBytes(8).toString('hex');
        res.setHeader('set-cookie', 'lhq_demo_sid=' + sid + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800');
        const rawTrade = String(url.searchParams.get('trade') || '').trim().toLowerCase();
        const tradeKey = Object.prototype.hasOwnProperty.call(PRESETS, rawTrade) ? rawTrade : 'plumber';
        resetDemoStore(demoStoreFor(sid), tradeKey);
      }
      if (url.pathname.toLowerCase() === '/app.html') {
        res.writeHead(302, { location: '/app', 'cache-control': 'no-store' });
        res.end();
        return;
      }
      if (url.pathname === '/app' || url.pathname === '/app/') {
        const a = store.getAuth();
        if (!a.email && setupTokenRequired(req)) {
          res.writeHead(302, { location: '/login', 'cache-control': 'no-store' });
          res.end();
          return;
        }
        if (a.email && !currentAuth(req).authed) {
          res.writeHead(302, { location: '/login', 'cache-control': 'no-store' });
          res.end();
          return;
        }
      }
      return serveStatic(req, res, url.pathname);
    } catch (err) {
      const status = (err && err.status) || 500;
      if (!res.headersSent) json(res, status, { error: status === 500 ? 'Server error.' : String(err.message || 'Request failed') });
      else res.end();
      if (status === 500) console.error('[lilanhq] request error:', err && err.stack ? err.stack : err);
    }
  });
  server.requestTimeout = 0; // keep Server-Sent Events (/api/events) connections open

  if (BACKUP_HOURS > 0) {
    const runAutoBackup = function () {
      try {
        const list = store.listBackups();
        const latest = list[0];
        if (!latest || Date.now() - latest.at > BACKUP_HOURS * 3600000) store.backupNow();
      } catch (_) {}
    };
    runAutoBackup();
    const backupTimer = setInterval(runAutoBackup, Math.min(BACKUP_HOURS * 3600000, 3600000));
    if (backupTimer.unref) backupTimer.unref();
  }

  if (GMAIL_POLL_MINUTES > 0) {
    const gmailTimer = setInterval(function () {
      const g = store.getGmail();
      if (g.tokens && g.tokens.refreshToken && store.getSettings().gmailAutoSync !== false) syncGmail().catch(function () {});
    }, GMAIL_POLL_MINUTES * 60000);
    if (gmailTimer.unref) gmailTimer.unref();
  }

  return { server, store };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 8899);
  const HOST = process.env.HOST || '127.0.0.1';
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  // Pull the mirrored store from GitHub (when configured) BEFORE loading the store / bootstrapping,
  // so a freshly restarted free host comes back with its real workspace instead of a blank one.
  const bootSync = stateSyncLib.makeSync(dataDir);
  const hydrate = bootSync.enabled
    ? bootSync.pull().then(function (r) {
        if (r.ok) {
          stateSyncLib.setPaused('');
          console.log('[lilanhq] State sync: ' + (r.found ? 'restored store from GitHub (' + r.bytes + ' bytes)' : 'no saved state in GitHub yet - starting fresh and will mirror from now on'));
        } else {
          stateSyncLib.setPaused(r.error || 'pull failed');
          console.log('[lilanhq] State sync: pull failed, running read-only for the mirror - ' + (r.error || 'unknown error'));
        }
      }).catch(function (err) {
        stateSyncLib.setPaused(String((err && err.message) || err));
        console.log('[lilanhq] State sync: pull failed - ' + ((err && err.message) || err));
      })
    : Promise.resolve();
  hydrate.then(function () {
    const { server } = createApp();
    server.listen(PORT, HOST, () => {
      console.log('LilanHQ running at http://' + (HOST === '0.0.0.0' ? '127.0.0.1' : HOST) + ':' + PORT + '/');
      console.log('Dashboard: http://' + (HOST === '0.0.0.0' ? '127.0.0.1' : HOST) + ':' + PORT + '/app');
      if (bootSync.enabled) {
        // If the remote copy was missing or a pull failed, retry the pull periodically until it works;
        // once it succeeds, pushes resume. (Pushes stay paused while the last pull failed so we never overwrite good data.)
        const retry = setInterval(function () {
          if (!stateSyncLib.isPaused()) { clearInterval(retry); return; }
          bootSync.pull().then(function (r) { if (r.ok) { stateSyncLib.setPaused(''); console.log('[lilanhq] State sync: pull recovered - mirroring enabled'); clearInterval(retry); } }).catch(function () {});
        }, 120000);
        if (retry.unref) retry.unref();
      }
    });
  });
}

module.exports = { createApp, looksLikeLeadEmail, parseGoogleReviewEmail };
