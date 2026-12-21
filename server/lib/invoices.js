'use strict';
/* Invoices: built from an accepted quote (or manually), printable document + email/reminder text. */
const { round2, formatMoney, fmtDate } = require('./quotes.js');

const DAY = 24 * 3600 * 1000;
const DEFAULT_DUE_DAYS = 14;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function firstNameOf(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'there';
}

function invoiceDocumentHtml(invoice, settings) {
  const biz = esc(settings.businessName || 'Your business');
  const phone = esc(settings.phone || '');
  const email = esc(settings.businessEmail || '');
  const address = esc(settings.address || '');
  const contactLine = [phone, email].filter(Boolean).join(' &middot; ');
  const bizSmall = [contactLine, address].filter(Boolean).join('<br>');
  const sig = esc(settings.signature || '');
  const logo = String((settings && settings.logo) || '');
  const logoHtml = /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(logo) ? '<img class="biz-logo" src="' + logo + '" alt="">' : '';
  const rows = (invoice.items || []).map((it) => (
    '<tr><td>' + esc(it.name) + '</td><td class="num">' + esc(it.qty) + '</td><td class="num">' + formatMoney(it.price, invoice.currency) + '</td><td class="num">' + formatMoney(it.lineTotal, invoice.currency) + '</td></tr>'
  )).join('');
  const notesBlock = invoice.notes ? '<div class="notes"><div class="label">Notes</div><p>' + esc(invoice.notes) + '</p></div>' : '';
  const paid = invoice.status === 'paid';
  const overdue = !paid && invoice.dueAt && Date.now() > invoice.dueAt;
  const statusLabel = paid ? 'PAID' : (overdue ? 'OVERDUE' : 'UNPAID');
  const statusClass = paid ? 'paid' : (overdue ? 'overdue' : 'unpaid');
  const footerLine = paid
    ? 'Paid' + (invoice.paidAt ? ' on ' + fmtDate(invoice.paidAt) : '') + ' &mdash; thank you.'
    : (overdue ? 'This invoice was due on ' + fmtDate(invoice.dueAt) + '.' : 'Payment due by ' + fmtDate(invoice.dueAt) + '.');
  const payLink = String((settings && settings.paymentLink) || '').trim();
  const payBlock = (!paid && payLink) ? '  <div class="valid">Pay online: <a href="' + esc(payLink) + '" target="_blank" rel="noopener">' + esc(payLink) + '</a></div>\n' : '';
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Invoice ' + esc(invoice.ref) + ' \u2014 ' + biz + '</title>\n<style>\n' +
    '*{box-sizing:border-box}body{margin:0;background:#f4f3ef;color:#0b1322;font-family:"Inter","Segoe UI",ui-sans-serif,system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased}\n' +
    '.toolbar{max-width:820px;margin:22px auto 0;padding:0 20px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}\n' +
    '.toolbar a{color:#606b82;text-decoration:none;font-size:13px;font-weight:600}.toolbar a:hover{color:#0b1322}\n' +
    '.toolbar button{height:40px;padding:0 20px;border-radius:999px;border:none;background:#0b1426;color:#f5f8ff;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer}\n' +
    '.sheet{max-width:820px;margin:18px auto 60px;background:#fff;border:1px solid rgba(15,28,56,.12);border-radius:18px;box-shadow:0 18px 40px -24px rgba(23,48,96,.28);padding:46px 48px 40px}\n' +
    '.top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;flex-wrap:wrap}\n' +
    '.biz{font-size:21px;font-weight:800;letter-spacing:-.03em;display:flex;align-items:center;gap:10px}.biz-logo{height:42px;max-width:120px;object-fit:contain;border-radius:6px;flex:none}.biz small{display:block;margin-top:5px;font-size:12.5px;font-weight:500;color:#606b82;letter-spacing:0}\n' +
    '.doc-title{text-align:right}.doc-title h1{margin:0;font-size:34px;font-weight:800;letter-spacing:-.04em;line-height:1;color:#0f7a4f}.doc-title div{margin-top:7px;font-family:ui-monospace,Consolas,monospace;font-size:11px;letter-spacing:.12em;color:#606b82}\n' +
    '.stamp{display:inline-block;margin-top:10px;padding:5px 12px;border-radius:999px;font-family:ui-monospace,Consolas,monospace;font-size:10px;letter-spacing:.14em;font-weight:700}\n' +
    '.stamp.paid{background:#e5f6ec;color:#0f7a4f;border:1px solid #a9dfc1}.stamp.unpaid{background:#fff4e5;color:#9a5b00;border:1px solid #f2d29b}.stamp.overdue{background:#fdeaea;color:#b42318;border:1px solid #f2b8b5}\n' +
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
    '<div class="toolbar"><a href="/app#invoices">&larr; Back to dashboard</a><button type="button" onclick="window.print()">Print / Save as PDF</button></div>\n' +
    '<div class="sheet">\n' +
    '  <div class="top"><div class="biz">' + logoHtml + '<span>' + biz + (bizSmall ? '<small>' + bizSmall + '</small>' : '') + '</span></div>' +
    '<div class="doc-title"><h1>INVOICE</h1><div>' + esc(invoice.ref) + '</div><span class="stamp ' + statusClass + '">' + statusLabel + '</span></div></div>\n' +
    '  <div class="meta"><div><div class="label">Billed to</div><div class="val">' + esc(invoice.customerName) + (invoice.customerEmail ? '<div class="sub">' + esc(invoice.customerEmail) + '</div>' : '') + '</div></div>' +
    '<div><div class="label">Date</div><div class="val">' + fmtDate(invoice.createdAt) + '</div></div>' +
    '<div><div class="label">Due</div><div class="val">' + fmtDate(invoice.dueAt) + '</div></div></div>\n' +
    '  <table><thead><tr><th>Service</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Line total</th></tr></thead><tbody>' + rows + '</tbody></table>\n' +
    '  <div class="total-row"><div class="total-box"><span>Total due</span><b>' + formatMoney(invoice.total, invoice.currency) + '</b></div></div>\n' +
    notesBlock + '\n' +
    '  <div class="valid">' + footerLine + '</div>\n' +
    payBlock +
    (sig ? '  <div class="sign">' + sig + '</div>\n' : '') +
    '</div>\n</body>\n</html>\n';
}

function invoiceEmailText(invoice, settings) {
  const s = settings || {};
  const biz = s.businessName || 'us';
  const sig = s.signature || biz;
  const lines = (invoice.items || []).map((it) => '- ' + it.name + ' x' + it.qty + '  ' + formatMoney(it.lineTotal, invoice.currency)).join('\n');
  const payLink = String((s && s.paymentLink) || '').trim();
  return [
    'Hi ' + firstNameOf(invoice.customerName) + ',',
    '',
    'Here is your invoice ' + invoice.ref + ' from ' + biz + '.',
    '',
    lines,
    '',
    'Total due: ' + formatMoney(invoice.total, invoice.currency),
    'Due by: ' + fmtDate(invoice.dueAt),
    (payLink ? 'Pay online: ' + payLink : ''),
    (invoice.notes ? '\nNotes: ' + invoice.notes : ''),
    '',
    'Thanks,',
    sig
  ].filter((x) => x !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function invoiceReminderText(invoice, settings) {
  const s = settings || {};
  const biz = s.businessName || 'us';
  const sig = s.signature || biz;
  const overdue = invoice.dueAt && Date.now() > invoice.dueAt;
  return [
    'Hi ' + firstNameOf(invoice.customerName) + ',',
    '',
    'Just a friendly reminder that invoice ' + invoice.ref + ' for ' + formatMoney(invoice.total, invoice.currency) + ' is ' + (overdue ? 'now overdue (it was due on ' + fmtDate(invoice.dueAt) + ')' : 'due on ' + fmtDate(invoice.dueAt)) + '.',
    '',
    'If you have already paid, please ignore this message — and thank you.',
    '',
    'Thanks,',
    sig
  ].join('\n');
}

module.exports = { DEFAULT_DUE_DAYS, round2, formatMoney, invoiceDocumentHtml, invoiceEmailText, invoiceReminderText };
