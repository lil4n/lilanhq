'use strict';
/* Tiny zero-dependency PDF text extractor for text-based PDFs (invoices, receipts).
 * Reads literal strings from content streams (Tj / TJ / ' / "), inflating FlateDecode streams.
 * Scanned/image-only PDFs have no text operators and return ''. */
const zlib = require('node:zlib');

function decodePdfString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') { out += ch; continue; }
    i++;
    const n = raw[i];
    if (n === undefined) break;
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\r';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === '(' || n === ')' || n === '\\') out += n;
    else if (n === '\r' || n === '\n') { /* line continuation */ }
    else if (n >= '0' && n <= '7') {
      let oct = n;
      while (oct.length < 3 && raw[i + 1] >= '0' && raw[i + 1] <= '7') { oct += raw[++i]; }
      out += String.fromCharCode(parseInt(oct, 8));
    } else out += n;
  }
  return out;
}

function extractStringsFromContent(content) {
  let out = '';
  let i = 0;
  const len = content.length;
  const readLiteral = (start) => {
    let depth = 1;
    let j = start + 1;
    let raw = '';
    while (j < len && depth > 0) {
      const c = content[j];
      if (c === '\\') { raw += c + (content[j + 1] || ''); j += 2; continue; }
      if (c === '(') { depth++; raw += c; }
      else if (c === ')') { depth--; if (depth > 0) raw += c; }
      else raw += c;
      j++;
    }
    return { text: decodePdfString(raw), end: j };
  };
  while (i < len) {
    const c = content[i];
    if (c === '(') {
      const r = readLiteral(i);
      // look ahead for a text operator (Tj, TJ, ', ")
      const tail = content.slice(r.end, r.end + 8);
      if (/^\s*(Tj|TJ|'|")/.test(tail) || /^\s*\]\s*TJ/.test(tail) || /^\s*-\d/.test(tail)) out += r.text;
      i = r.end;
    } else if (c === 'T' && content[i + 1] === '*' && content[i - 1] !== 'T') {
      out += '\n';
      i += 2;
    } else if (c === 'T' && (content[i + 1] === 'd' || content[i + 1] === 'D' || content[i + 1] === 'm')) {
      // Td / TD take "tx ty": a non-zero vertical move means a new line; Tm sets a new text matrix (new line).
      let isNewline = content[i + 1] === 'm';
      if (!isNewline) {
        const before = content.slice(Math.max(0, i - 40), i);
        const m2 = before.match(/([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s*$/);
        if (m2) isNewline = Math.abs(parseFloat(m2[2])) > 0.01;
      }
      out += isNewline ? '\n' : ' ';
      i += 2;
    } else {
      i++;
    }
  }
  return out;
}

function extractPdfText(buffer) {
  if (!buffer || !buffer.length) return '';
  const latin = Buffer.from(buffer).toString('latin1');
  if (latin.indexOf('%PDF') === -1) return '';
  const chunks = [];
  const re = /stream\r?\n?([\s\S]*?)\r?\n?endstream/g;
  let m;
  while ((m = re.exec(latin)) !== null) {
    const raw = Buffer.from(m[1], 'latin1');
    let data = null;
    try { data = zlib.inflateSync(raw); } catch (_) {
      try { data = zlib.inflateRawSync(raw); } catch (_) { data = raw; }
    }
    const content = data.toString('latin1');
    if (/BT[\s\S]*ET/.test(content) || /T[jJdD*]/.test(content)) {
      const txt = extractStringsFromContent(content);
      if (txt.trim()) chunks.push(txt);
    }
  }
  return chunks.join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, 12000);
}

module.exports = { extractPdfText, extractStringsFromContent };
