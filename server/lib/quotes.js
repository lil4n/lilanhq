'use strict';
/* Quote Generator: build quotes from the price list + render a printable quote document. */
const DAY = 24 * 3600 * 1000;
const VALID_DAYS = 14;

const SYMBOLS = { EUR: '\u20ac', USD: '$', GBP: '\u00a3' };

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function formatMoney(amount, currency) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return '\u2014';
  const cur = SYMBOLS[currency] ? currency : 'EUR';
  return SYMBOLS[cur] + Number(amount).toFixed(2);
}

function nextQuoteRef(quotes, now) {
  const yr = new Date(now || Date.now()).getFullYear();
  let max = 0;
  for (const q of quotes || []) {
    const m = String(q.ref || '').match(/^Q-(\d{4})-(\d+)$/);
    if (m && Number(m[1]) === yr) max = Math.max(max, Number(m[2]));
  }
  return 'Q-' + yr + '-' + String(max + 1).padStart(4, '0');
}

function buildQuote(input, catalogue, ref, now, opts) {
  const t = now || Date.now();
  const o = opts || {};
  const validDays = Number.isInteger(o.validDays) && o.validDays > 0 ? o.validDays : VALID_DAYS;
  const currency = ['EUR', 'USD', 'GBP'].indexOf(o.currency) > -1 ? o.currency : 'EUR';
  const items = (input.items || []).map((it) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) throw Object.assign(new Error('Invalid quote items.'), { status: 400 });
    const svc = (catalogue || []).find((c) => c.id === it.id);
    if (!svc) throw Object.assign(new Error('Unknown service in price list.'), { status: 400 });
    if (typeof it.qty !== 'number' || !Number.isInteger(it.qty) || it.qty < 1 || it.qty > 99) {
      throw Object.assign(new Error('Quantity must be a whole number from 1 to 99.'), { status: 400 });
    }
    return { name: svc.name, price: round2(svc.price), qty: it.qty, lineTotal: round2(svc.price * it.qty) };
  });
  if (!items.length) throw Object.assign(new Error('Pick at least one service for the quote.'), { status: 400 });
  const total = round2(items.reduce((s, it) => s + it.lineTotal, 0));
  return {
    id: 'q_' + Math.random().toString(36).slice(2, 10),
    ref,
    customerName: String(input.customerName || '').trim().slice(0, 80),
    customerEmail: String(input.customerEmail || '').trim().slice(0, 120),
    notes: String(input.notes || '').replace(/\r\n/g, '\n').trim().slice(0, 1000),
    items,
    total,
    currency,
    createdAt: t,
    validUntil: t + validDays * DAY,
    status: 'draft',
    sentAt: null
  };
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.getDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getFullYear();
}

function quoteDocumentHtml(quote, settings) {
  const biz = esc(settings.businessName || 'Your business');
  const phone = esc(settings.phone || '');
  const email = esc(settings.businessEmail || '');
  const address = esc(settings.address || '');
  const contactLine = [phone, email].filter(Boolean).join(' &middot; ');
  const bizSmall = [contactLine, address].filter(Boolean).join('<br>');
  const sig = esc(settings.signature || '');
  const rows = (quote.items || []).map((it) => (
    '<tr><td>' + esc(it.name) + '</td><td class="num">' + esc(it.qty) + '</td><td class="num">' + formatMoney(it.price, quote.currency) + '</td><td class="num">' + formatMoney(it.lineTotal, quote.currency) + '</td></tr>'
  )).join('');
  const notesBlock = quote.notes ? '<div class="notes"><div class="label">Notes</div><p>' + esc(quote.notes) + '</p></div>' : '';
  const valid = fmtDate(quote.validUntil);
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Quote ' + esc(quote.ref) + ' \u2014 ' + biz + '</title>\n<style>\n' +
    '*{box-sizing:border-box}body{margin:0;background:#f4f3ef;color:#0b1322;font-family:"Inter","Segoe UI",ui-sans-serif,system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased}\n' +
    '.toolbar{max-width:820px;margin:22px auto 0;padding:0 20px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}\n' +
    '.toolbar a{color:#606b82;text-decoration:none;font-size:13px;font-weight:600}.toolbar a:hover{color:#0b1322}\n' +
    '.toolbar button{height:40px;padding:0 20px;border-radius:999px;border:none;background:#0b1426;color:#f5f8ff;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer}\n' +
    '.sheet{max-width:820px;margin:18px auto 60px;background:#fff;border:1px solid rgba(15,28,56,.12);border-radius:18px;box-shadow:0 18px 40px -24px rgba(23,48,96,.28);padding:46px 48px 40px}\n' +
    '.top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;flex-wrap:wrap}\n' +
    '.biz{font-size:21px;font-weight:800;letter-spacing:-.03em}.biz small{display:block;margin-top:5px;font-size:12.5px;font-weight:500;color:#606b82;letter-spacing:0}\n' +
    '.doc-title{text-align:right}.doc-title h1{margin:0;font-size:34px;font-weight:800;letter-spacing:-.04em;line-height:1;color:#2563eb}.doc-title div{margin-top:7px;font-family:ui-monospace,Consolas,monospace;font-size:11px;letter-spacing:.12em;color:#606b82}\n' +
    '.meta{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap;margin-top:34px;padding-top:24px;border-top:1px solid rgba(15,28,56,.12)}\n' +
    '.label{font-family:ui-monospace,Consolas,monospace;font-size:9.5px;letter-spacing:.16em;text-transform:uppercase;color:#8a94a9;margin-bottom:7px}\n' +
    '.meta .val{font-size:14.5px;font-weight:600;line-height:1.5}.meta .sub{font-size:12.5px;color:#606b82;font-weight:400}\n' +
    'table{width:100%;border-collapse:collapse;margin-top:30px}th{font-family:ui-monospace,Consolas,monospace;font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:#8a94a9;font-weight:500;text-align:left;padding:0 0 10px;border-bottom:1.5px solid #0b1322}\n' +
    'th.num,td.num{text-align:right;white-space:nowrap}td{padding:13px 0;border-bottom:1px solid rgba(15,28,56,.10);font-size:14px;color:#27324a}\n' +
    '.total-row{display:flex;justify-content:flex-end;margin-top:20px}.total-box{min-width:230px;border-radius:14px;background:#f4f3ef;padding:16px 18px;display:flex;justify-content:space-between;align-items:baseline;gap:22px}\n' +
    '.total-box span{font-family:ui-monospace,Consolas,monospace;font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:#606b82}.total-box b{font-size:26px;font-weight:800;letter-spacing:-.04em}\n' +
    '.notes{margin-top:26px;padding-top:20px;border-top:1px solid rgba(15,28,56,.12)}.notes p{margin:0;font-size:13.5px;line-height:1.6;color:#27324a;white-space:pre-wrap;max-width:60ch}\n' +
    '.valid{margin-top:18px;font-size:12.5px;color:#606b82}\n' +
    '.sign{margin-top:34px;padding-top:18px;border-top:1px solid rgba(15,28,56,.12);font-size:13.5px;font-weight:600}\n' +
    '@media(max-width:640px){.sheet{margin:14px 12px 40px;padding:28px 22px 26px;border-radius:14px}.doc-title{text-align:left}.toolbar{padding:0 16px}}\n' +
    '@media print{body{background:#fff}.toolbar{display:none}.sheet{max-width:none;margin:0;border:none;box-shadow:none;border-radius:0;padding:24px 8px}}\n' +
    '</style>\n</head>\n<body>\n' +
    '<div class="toolbar"><a href="/app#quotes">&larr; Back to dashboard</a><button type="button" onclick="window.print()">Print / Save as PDF</button></div>\n' +
    '<div class="sheet">\n' +
    '  <div class="top"><div class="biz">' + biz + (bizSmall ? '<small>' + bizSmall + '</small>' : '') + '</div>' +
    '<div class="doc-title"><h1>QUOTE</h1><div>' + esc(quote.ref) + '</div></div></div>\n' +
    '  <div class="meta"><div><div class="label">Prepared for</div><div class="val">' + esc(quote.customerName) + (quote.customerEmail ? '<div class="sub">' + esc(quote.customerEmail) + '</div>' : '') + '</div></div>' +
    '<div><div class="label">Date</div><div class="val">' + fmtDate(quote.createdAt) + '</div></div>' +
    '<div><div class="label">Valid until</div><div class="val">' + valid + '</div></div></div>\n' +
    '  <table><thead><tr><th>Service</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line total</th></tr></thead><tbody>' + rows + '</tbody></table>\n' +
    '  <div class="total-row"><div class="total-box"><span>Total</span><b>' + formatMoney(quote.total, quote.currency) + '</b></div></div>\n' +
    notesBlock + '\n' +
    '  <div class="valid">This quote is valid until ' + valid + '.</div>\n' +
    (sig ? '  <div class="sign">' + sig + '</div>\n' : '') +
    '</div>\n</body>\n</html>\n';
}

module.exports = { VALID_DAYS, round2, formatMoney, nextQuoteRef, buildQuote, quoteDocumentHtml, fmtDate };
