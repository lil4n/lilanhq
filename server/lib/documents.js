'use strict';
/* Data Extractor: pull structured fields out of invoice / receipt / enquiry text.
 * Template extraction works with zero AI usage; optional Gemini extraction returns strict JSON.
 */
const { geminiGenerate, aiErrorLabel, aiModelLabel } = require('./reply');

const DOC_TYPES = ['Invoice', 'Receipt', 'Enquiry', 'Other'];
const CURRENCIES = ['EUR', 'USD', 'GBP'];
const MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12
};

function pad2(n) { return String(n).padStart(2, '0'); }

function validYmd(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return '';
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
  return String(y) + '-' + pad2(m) + '-' + pad2(d);
}

function normalizeDate(str) {
  if (!str) return '';
  const s = String(str).trim();
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/(\d{1,2})[\/\.\-](\d{1,2})[\/\.\-](\d{2,4})/);
  if (m) {
    let y = Number(m[3]);
    if (m[3].length === 2) y = 2000 + y;
    return validYmd(y, Number(m[2]), Number(m[1]));
  }
  m = s.match(/(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return validYmd(Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1]));
  m = s.match(/([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return validYmd(Number(m[3]), MONTHS[m[1].toLowerCase()], Number(m[2]));
  return '';
}

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  if (String(v).indexOf('-') !== -1) return null; // negative amounts are not valid document totals
  let s = String(v).trim().replace(/[^0-9.,]/g, '');
  if (!s || s === '.' || s === ',') return null;
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s) || /^\d+,\d{1,2}$/.test(s)) {
    // European style: 1.200,00 or 240,00
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    // European thousands without decimals: 1.200
    s = s.replace(/\./g, '');
  } else {
    // US/UK style: commas are thousands separators, dot is the decimal
    s = s.replace(/,/g, '');
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function amountOn(line) {
  const NUM = '(-?[0-9][0-9.,\\u00a0 ]*[0-9]|-?[0-9])';
  const CUR = '(?:\\u20ac|\\u00a3|\\$|EUR|USD|GBP)';
  const m = line.match(new RegExp(CUR + '\\s*' + NUM + '|' + NUM + '\\s*' + CUR, 'i'));
  if (m) return toNum(m[1] || m[2]);
  const after = line.match(new RegExp('[:=]\\s*' + NUM + '\\s*$'));
  if (after) return toNum(after[1]);
  return null;
}

function amountAfterLabel(line, labelPattern) {
  const m = line.match(new RegExp(labelPattern + '[^0-9\\n]{0,14}([0-9][0-9.,\\u00a0 ]*[0-9]|[0-9])', 'i'));
  return m ? toNum(m[1]) : null;
}

function detectDocType(text) {
  if (/invoice/i.test(text)) return 'Invoice';
  if (/receipt/i.test(text)) return 'Receipt';
  if (/(enquiry|inquiry|subject:|^from:)/im.test(text)) return 'Enquiry';
  return 'Other';
}

function extractTemplate(text) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const docType = detectDocType(raw);

  let vendor = '';
  const fromLine = lines.find((l) => /^from:\s*/i.test(l));
  if (fromLine) vendor = fromLine.replace(/^from:\s*/i, '').replace(/<[^>]+>/g, '').trim();
  if (!vendor) {
    const candidate = lines.find((l) => !/^(invoice|receipt|tax invoice|from:|date:|to:|bill to:|subject:)/i.test(l) && !/^[\d\s.,:/-]+$/.test(l) && l.length <= 80);
    if (candidate) vendor = candidate.replace(/\s*[-|\u2013]?\s*\b(invoice|receipt)\b.*$/i, '').trim();
  }

  let ref = '';
  const refLine = lines.find((l) => /^(invoice|receipt)\s*(no\.?|number|#)?\s*[:\s#]/i.test(l) || /^(ref|reference)\s*[:\s]/i.test(l));
  if (refLine) {
    const m = refLine.match(/[:#]\s*([A-Za-z0-9][A-Za-z0-9\/-]{1,30})/) || refLine.match(/^(?:invoice|receipt)\s+(?:no\.?\s*)?([A-Za-z0-9][A-Za-z0-9\/-]{1,30})/i);
    if (m) ref = m[1].replace(/[.,;]$/, '');
  }
  if (!ref) {
    // Reference embedded mid-line, e.g. "Ego Supplies Ltd Invoice INV-EGO-77"
    const mRef = raw.match(/\b(?:invoice|inv|receipt|rcpt|ref(?:erence)?)\s*(?:no\.?|number|#|:)?\s*((?=[A-Za-z0-9\/-]*\d)[A-Za-z0-9][A-Za-z0-9\/-]{2,})/i);
    if (mRef) ref = mRef[1].replace(/[.,;]$/, '');
  }

  let date = '';
  const dateLine = lines.find((l) => /^(date|issued|invoice date|receipt date)\b/i.test(l));
  if (dateLine) {
    const val = dateLine.replace(/^[^:]*:\s*/, '').replace(/^(date|issued|invoice date|receipt date)\s+/i, '');
    date = normalizeDate(val);
  }
  if (!date) {
    const m = raw.match(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\.-]\d{1,2}[\/\.-]\d{2,4})\b/);
    if (m) date = normalizeDate(m[1]);
  }

  let net = null, vat = null, total = null;
  let totalUnmodified = null;
  let totalModified = null;
  for (const line of lines) {
    const l = line.toLowerCase();
    const isTotalLine = /\b(total|amount due|balance due|grand total)\b/.test(l);
    const totalModifiesVat = isTotalLine && /\b(incl|including|excl|excluding|before|after)\b/.test(l);
    // PDF invoices often put several labels on one line ("Date: ... Net 100.00 VAT 23.00 Total 123.00 EUR").
    const labelCount = (l.match(/\b(total|amount due|balance due|grand total|vat|tax|subtotal|sub-total|sub total|net|before tax|excl\.? vat)\b/g) || []).length;
    const multi = labelCount > 1;
    if (isTotalLine) {
      const a = multi ? amountAfterLabel(line, '\\b(?:grand total|total|amount due|balance due)\\b') : amountOn(line);
      if (a !== null) {
        if (!totalModifiesVat) { if (totalUnmodified === null) totalUnmodified = a; }
        else if (totalModified === null) totalModified = a;
      }
    }
    if (vat === null && !totalModifiesVat && /\b(vat|tax)\b/.test(l)) {
      const a = multi ? amountAfterLabel(line, '\\b(?:vat|tax)\\b') : amountOn(line);
      if (a !== null) vat = a;
    }
    if (net === null && /\b(subtotal|sub-total|sub total|net|before tax|excl\.? vat)\b/.test(l)) {
      const a = multi ? amountAfterLabel(line, '\\b(?:subtotal|sub-total|sub total|net|before tax|excl\\.? vat)\\b') : amountOn(line);
      if (a !== null) net = a;
    }
  }
  // Prefer a plain "Total" line over "Total incl./excl. VAT" when both appear.
  total = totalUnmodified !== null ? totalUnmodified : totalModified;
  if (total !== null && vat !== null && net === null) net = round2(total - vat);
  if (total === null && net !== null) total = round2(net + (vat || 0));

  let currency = 'EUR';
  if (/\u00a3|GBP/.test(raw)) currency = 'GBP';
  else if (/\$|USD/.test(raw)) currency = 'USD';

  return { docType, vendor: vendor.slice(0, 120), ref: ref.slice(0, 60), date, net, vat, total, currency };
}

function sanitizeExtracted(obj) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const dt = String(o.docType || '');
  const docType = DOC_TYPES.find((x) => x.toLowerCase() === dt.trim().toLowerCase()) || 'Other';
  const cur = String(o.currency || '').trim().toUpperCase();
  return {
    docType,
    vendor: String(o.vendor || '').trim().slice(0, 120),
    ref: String(o.ref || '').trim().slice(0, 60),
    date: normalizeDate(o.date || ''),
    net: toNum(o.net),
    vat: toNum(o.vat),
    total: toNum(o.total),
    currency: CURRENCIES.includes(cur) ? cur : 'EUR'
  };
}

function buildExtractPrompt(text) {
  return [
    'Extract the key fields from this business document (invoice, receipt or enquiry email).',
    'Return ONLY a JSON object with exactly these keys:',
    '{"docType":"Invoice|Receipt|Enquiry|Other","vendor":"...","ref":"...","date":"YYYY-MM-DD or empty string","net":number or null,"vat":number or null,"total":number or null,"currency":"EUR|USD|GBP"}',
    'No markdown, no explanation. If a value is not present, use "" or null. Dates must be YYYY-MM-DD.',
    '',
    'Document:',
    String(text || '').slice(0, 6000)
  ].join('\n');
}

function parseJsonLoose(raw) {
  let t = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a === -1 || b === -1 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch (_) { return null; }
}

async function aiExtract(text, settings, opts) {
  const raw = await geminiGenerate(buildExtractPrompt(text), settings, { ...(opts || {}), temperature: 0.1, maxOutputTokens: 500 });
  const parsed = parseJsonLoose(raw);
  if (!parsed) throw Object.assign(new Error('AI returned invalid JSON'), { status: 0 });
  return sanitizeExtracted(parsed);
}

async function extractDocument(text, settings, opts) {
  if (String(settings.aiKey || '').trim()) {
    try {
      const extracted = await aiExtract(text, settings, opts);
      return { extracted, source: 'ai', note: 'Extracted with ' + aiModelLabel(settings) };
    } catch (err) {
      return { extracted: extractTemplate(text), source: 'template', note: 'AI failed (' + aiErrorLabel(err) + ') - used smart template' };
    }
  }
  return { extracted: extractTemplate(text), source: 'template', note: 'Smart template (no AI key needed)' };
}

function titleFor(extracted) {
  const parts = [extracted.docType || 'Document'];
  if (extracted.ref) parts.push(extracted.ref);
  if (extracted.vendor) parts.push('- ' + extracted.vendor);
  return parts.join(' ').slice(0, 140);
}

module.exports = { DOC_TYPES, CURRENCIES, normalizeDate, toNum, extractTemplate, sanitizeExtracted, buildExtractPrompt, parseJsonLoose, aiExtract, extractDocument, titleFor };
