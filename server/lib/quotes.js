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
    if (typeof it.qty !== 'number' || !Number.isInteger(it.qty) || it.qty < 1 || it.qty > 99) {
      throw Object.assign(new Error('Quantity must be a whole number from 1 to 99.'), { status: 400 });
    }
    if (it.custom === true) {
      const name = String(it.name == null ? '' : it.name).replace(/\r\n/g, '\n').trim().slice(0, 80);
      if (!name) throw Object.assign(new Error('A one-off item needs a name.'), { status: 400 });
      if (typeof it.price !== 'number' || !Number.isFinite(it.price) || it.price < 0 || it.price > 100000) {
        throw Object.assign(new Error('A one-off item needs a price between 0 and 100000.'), { status: 400 });
      }
      const price = round2(it.price);
      return { name, price, qty: it.qty, lineTotal: round2(price * it.qty), custom: true };
    }
    const svc = (catalogue || []).find((c) => c.id === it.id);
    if (!svc) throw Object.assign(new Error('Unknown service in price list.'), { status: 400 });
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
  const logo = String((settings && settings.logo) || '');
  const logoHtml = /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(logo) ? '<img class="biz-logo" src="' + logo + '" alt="">' : '';
  const rows = (quote.items || []).map((it) => (
    '<tr><td>' + esc(it.name) + '</td><td class="num">' + esc(it.qty) + '</td><td class="num">' + formatMoney(it.price, quote.currency) + '</td><td class="num">' + formatMoney(it.lineTotal, quote.currency) + '</td></tr>'
  )).join('');
  const notesBlock = quote.notes ? '<div class="notes"><div class="label">Notes</div><p>' + esc(quote.notes) + '</p></div>' : '';
  const valid = fmtDate(quote.validUntil);
  const payLink = String((settings && settings.paymentLink) || '').trim();
  const depPct = Math.max(0, Math.min(100, Math.round(Number(settings && settings.depositPercent) || 0)));
  const depAmount = formatMoney(round2((Number(quote.total) || 0) * depPct / 100), quote.currency);
  const depositBlock = (quote.status === 'sent' && payLink && depPct > 0)
    ? '<div class="paybox"><div class="label">Book your slot</div><p>Pay a ' + depPct + '% deposit of <b>' + depAmount + '</b> to lock in the job.</p><a class="paybtn" href="' + esc(payLink) + '" target="_blank" rel="noopener">Pay deposit &rarr;</a></div>'
    : '';
  const signedLine = (quote.status === 'accepted' && quote.signatureName)
    ? '<div class="signed">Accepted by ' + esc(quote.signatureName) + (quote.signatureAt ? ' on ' + fmtDate(quote.signatureAt) : '') + '.</div>'
    : '';
  const signBox = quote.status === 'sent'
    ? '<div class="signbox" id="signBox"><div class="label">Accept this quote</div><p>Type your full name to sign and accept. We will get the job booked in and send your invoice.</p>' +
      '<div class="signrow"><input id="signName" type="text" maxlength="100" placeholder="Your full name" autocomplete="name" aria-label="Your full name"><button type="button" id="signAccept">Accept quote</button></div>' +
      '<div class="signerr" id="signErr"></div>' +
      '<button type="button" class="decline" id="signDecline">No thanks, decline this quote</button></div>'
    : '';
  const scriptBlock = quote.status === 'sent'
    ? '<script>(function(){var qid=' + JSON.stringify(String(quote.id)) + ';var qs=location.search.indexOf("demo=1")>-1?"?demo=1":"";function post(action,body){return fetch("/api/quote-public/"+encodeURIComponent(qid)+"/"+action+qs,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body||{})}).then(function(r){return r.json().then(function(j){return {ok:r.ok,data:j};});});}var b=document.getElementById("signAccept"),n=document.getElementById("signName"),e=document.getElementById("signErr"),d=document.getElementById("signDecline");if(!b)return;b.addEventListener("click",function(){var name=(n.value||"").trim();if(name.length<2){e.textContent="Please type your full name to sign.";n.focus();return;}b.disabled=true;b.textContent="Accepting...";post("accept",{name:name}).then(function(r){if(!r.ok){e.textContent=(r.data&&r.data.error)||"Could not accept - please try again.";b.disabled=false;b.textContent="Accept quote";return;}location.reload();}).catch(function(){e.textContent="Network error - please try again.";b.disabled=false;b.textContent="Accept quote";});});if(d)d.addEventListener("click",function(){if(!confirm("Decline this quote?"))return;post("decline",{}).then(function(r){if(r.ok)location.reload();else e.textContent=(r.data&&r.data.error)||"Could not decline.";});});})();</' + 'script>'
    : '';
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Quote ' + esc(quote.ref) + ' \u2014 ' + biz + '</title>\n<style>\n' +
    '*{box-sizing:border-box}body{margin:0;background:#f4f3ef;color:#0b1322;font-family:"Inter","Segoe UI",ui-sans-serif,system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased}\n' +
    '.toolbar{max-width:820px;margin:22px auto 0;padding:0 20px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}\n' +
    '.toolbar a{color:#606b82;text-decoration:none;font-size:13px;font-weight:600}.toolbar a:hover{color:#0b1322}\n' +
    '.toolbar button{height:40px;padding:0 20px;border-radius:999px;border:none;background:#0b1426;color:#f5f8ff;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer}\n' +
    '.sheet{max-width:820px;margin:18px auto 60px;background:#fff;border:1px solid rgba(15,28,56,.12);border-radius:18px;box-shadow:0 18px 40px -24px rgba(23,48,96,.28);padding:46px 48px 40px}\n' +
    '.top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;flex-wrap:wrap}\n' +
    '.biz{font-size:21px;font-weight:800;letter-spacing:-.03em;display:flex;align-items:center;gap:10px}.biz-logo{height:42px;max-width:120px;object-fit:contain;border-radius:6px;flex:none}.biz small{display:block;margin-top:5px;font-size:12.5px;font-weight:500;color:#606b82;letter-spacing:0}\n' +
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
    '.signed{margin-top:18px;font-size:13.5px;font-weight:600;color:#0f7a4f}\n' +
    '.paybox,.signbox{margin-top:26px;padding:20px 22px;border:1px solid rgba(15,28,56,.14);border-radius:14px;background:#f8f7f3}\n' +
    '.paybox p,.signbox p{margin:0 0 12px;font-size:13.5px;line-height:1.55;color:#27324a}\n' +
    '.paybtn{display:inline-block;padding:11px 20px;border-radius:999px;background:#0f7a4f;color:#fff;text-decoration:none;font-size:13.5px;font-weight:600}\n' +
    '.signrow{display:flex;gap:10px;flex-wrap:wrap}\n' +
    '.signrow input{flex:1;min-width:180px;height:42px;padding:0 14px;border:1px solid rgba(15,28,56,.2);border-radius:10px;font:inherit;font-size:15px;background:#fff}\n' +
    '.signrow button,.decline{font:inherit;cursor:pointer}\n' +
    '.signrow button{height:42px;padding:0 22px;border-radius:999px;border:none;background:#0b1426;color:#f5f8ff;font-size:13.5px;font-weight:600}\n' +
    '.signrow button:disabled{opacity:.6;cursor:default}\n' +
    '.signerr{margin-top:8px;font-size:12.5px;color:#b42318;min-height:16px}\n' +
    '.decline{margin-top:6px;padding:0;border:none;background:none;color:#606b82;font-size:12.5px;text-decoration:underline}\n' +
    '@media(max-width:640px){.sheet{margin:14px 12px 40px;padding:28px 22px 26px;border-radius:14px}.doc-title{text-align:left}.toolbar{padding:0 16px}}\n' +
    '@media print{body{background:#fff}.toolbar{display:none}.sheet{max-width:none;margin:0;border:none;box-shadow:none;border-radius:0;padding:24px 8px}.signbox{display:none}}\n' +
    '</style>\n</head>\n<body>\n' +
    '<div class="toolbar"><a href="/app#quotes">&larr; Back to dashboard</a><button type="button" onclick="window.print()">Print / Save as PDF</button></div>\n' +
    '<div class="sheet">\n' +
    '  <div class="top"><div class="biz">' + logoHtml + '<span>' + biz + (bizSmall ? '<small>' + bizSmall + '</small>' : '') + '</span></div>' +
    '<div class="doc-title"><h1>QUOTE</h1><div>' + esc(quote.ref) + '</div></div></div>\n' +
    '  <div class="meta"><div><div class="label">Prepared for</div><div class="val">' + esc(quote.customerName) + (quote.customerEmail ? '<div class="sub">' + esc(quote.customerEmail) + '</div>' : '') + '</div></div>' +
    '<div><div class="label">Date</div><div class="val">' + fmtDate(quote.createdAt) + '</div></div>' +
    '<div><div class="label">Valid until</div><div class="val">' + valid + '</div></div></div>\n' +
    '  <table><thead><tr><th>Service</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line total</th></tr></thead><tbody>' + rows + '</tbody></table>\n' +
    '  <div class="total-row"><div class="total-box"><span>Total</span><b>' + formatMoney(quote.total, quote.currency) + '</b></div></div>\n' +
    notesBlock + '\n' +
    '  <div class="valid">This quote is valid until ' + valid + '.</div>\n' +
    signedLine + depositBlock + signBox +
    (sig ? '  <div class="sign">' + sig + '</div>\n' : '') +
    '</div>\n' + scriptBlock + '</body>\n</html>\n';
}

module.exports = { VALID_DAYS, round2, formatMoney, nextQuoteRef, buildQuote, quoteDocumentHtml, fmtDate };
