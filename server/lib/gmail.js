'use strict';
/* Real Gmail connector: OAuth2 authorization code + offline refresh, Gmail REST API read/send.
 * Zero dependencies - uses global fetch. Endpoint URLs can be overridden by env vars (used by tests/mocks).
 */
const crypto = require('node:crypto');

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send'
];

function endpoints() {
  return {
    auth: process.env.GMAIL_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    token: process.env.GMAIL_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    api: (process.env.GMAIL_API_BASE || 'https://gmail.googleapis.com/gmail/v1').replace(/\/+$/, ''),
    revoke: process.env.GMAIL_REVOKE_URL || 'https://oauth2.googleapis.com/revoke'
  };
}

function randomState() {
  return crypto.randomBytes(20).toString('hex');
}

function buildAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  });
  return endpoints().auth + '?' + params.toString();
}

async function exchangeCode({ clientId, clientSecret, redirectUri, code, fetchImpl }) {
  const f = fetchImpl || fetch;
  const res = await f(endpoints().token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code, grant_type: 'authorization_code' }).toString()
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok || !json || !json.access_token) {
    const err = new Error((json && (json.error_description || json.error)) || ('Token exchange failed (HTTP ' + res.status + ')'));
    if (json && json.error) err.code = json.error;
    throw err;
  }
  return json;
}

async function ensureAccessToken(gmail, fetchImpl) {
  const f = fetchImpl || fetch;
  const t = gmail && gmail.tokens;
  if (!t) throw new Error('Gmail is not connected.');
  if (t.accessToken && t.expiresAt && Date.now() < t.expiresAt - 30000) {
    return { accessToken: t.accessToken, refreshed: false, expiresAt: t.expiresAt };
  }
  if (!t.refreshToken) throw new Error('Gmail session expired - reconnect Gmail.');
  const res = await f(endpoints().token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: gmail.clientId, client_secret: gmail.clientSecret, refresh_token: t.refreshToken, grant_type: 'refresh_token' }).toString()
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok || !json || !json.access_token) {
    const err = new Error((json && (json.error_description || json.error)) || ('Token refresh failed (HTTP ' + res.status + ')'));
    if (json && json.error) err.code = json.error;
    throw err;
  }
  return { accessToken: json.access_token, refreshed: true, expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000 };
}

async function apiRequest(accessToken, pathname, opts, fetchImpl) {
  const f = fetchImpl || fetch;
  const o = opts || {};
  const res = await f(endpoints().api + pathname, {
    method: o.method || 'GET',
    headers: Object.assign({ authorization: 'Bearer ' + accessToken }, o.body ? { 'content-type': 'application/json' } : {}),
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || json.error.status)) || ('Gmail API error (HTTP ' + res.status + ')');
    throw Object.assign(new Error(String(msg).slice(0, 200)), { status: res.status });
  }
  return json || {};
}

async function getProfileEmail(accessToken, fetchImpl) {
  const data = await apiRequest(accessToken, '/users/me/profile', {}, fetchImpl);
  return data.emailAddress || '';
}

async function listUnreadMessages(accessToken, fetchImpl, maxResults, pageToken) {
  const limit = Math.max(1, Math.min(100, Number(maxResults) || 50));
  let pathname = '/users/me/messages?q=' + encodeURIComponent('is:unread in:inbox') + '&maxResults=' + limit;
  if (pageToken) pathname += '&pageToken=' + encodeURIComponent(pageToken);
  const data = await apiRequest(accessToken, pathname, {}, fetchImpl);
  return {
    ids: Array.isArray(data.messages) ? data.messages.map((m) => m.id).filter(Boolean) : [],
    nextPageToken: data.nextPageToken || ''
  };
}

async function getMessage(accessToken, id, fetchImpl) {
  return apiRequest(accessToken, '/users/me/messages/' + encodeURIComponent(id) + '?format=full', {}, fetchImpl);
}

async function sendReply(accessToken, raw, threadId, fetchImpl) {
  if (typeof threadId === 'function') { fetchImpl = threadId; threadId = ''; }
  const body = { raw };
  if (threadId) body.threadId = String(threadId);
  return apiRequest(accessToken, '/users/me/messages/send', { method: 'POST', body }, fetchImpl);
}

async function markRead(accessToken, id, fetchImpl) {
  return apiRequest(accessToken, '/users/me/messages/' + encodeURIComponent(id) + '/modify', { method: 'POST', body: { removeLabelIds: ['UNREAD'] } }, fetchImpl);
}

async function revokeToken(token, fetchImpl) {
  if (!token) return;
  const f = fetchImpl || fetch;
  try {
    await f(endpoints().revoke + '?token=' + encodeURIComponent(token), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  } catch (_) {}
}

/* ---------- message parsing ---------- */

function headerValue(headers, name) {
  const target = name.toLowerCase();
  for (const h of headers || []) {
    if (String(h.name || '').toLowerCase() === target) return String(h.value || '');
  }
  return '';
}

function parseAddress(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(.*?)<([^>]+)>$/);
  if (m) return { name: (m[1].trim().replace(/^["']|["']$/g, '') || m[2].split('@')[0]), email: m[2].trim() };
  if (/@/.test(s)) return { name: s.split('@')[0], email: s };
  return { name: s || 'Unknown sender', email: '' };
}

function decodeEncodedWords(input) {
  let s = String(input == null ? '' : input);
  s = s.replace(/(\?=)\s+(=\?)/g, '$1$2');
  s = s.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (m, charset, enc, text) => {
    try {
      let buf;
      if (enc.toUpperCase() === 'B') {
        buf = Buffer.from(text, 'base64');
      } else {
        const bytes = [];
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (ch === '_') bytes.push(0x20);
          else if (ch === '=' && i + 2 < text.length) { bytes.push(parseInt(text.slice(i + 1, i + 3), 16)); i += 2; }
          else bytes.push(ch.charCodeAt(0) & 0xff);
        }
        buf = Buffer.from(bytes);
      }
      const cs = String(charset || 'utf-8').toLowerCase();
      if (cs === 'utf-8' || cs === 'utf8' || cs === 'us-ascii' || cs === 'ascii') return buf.toString('utf8');
      try { return new TextDecoder(cs).decode(buf); } catch (_) { return buf.toString('utf8'); }
    } catch (_) { return m; }
  });
  return s;
}

const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d', sbquo: '\u201a', bdquo: '\u201e',
  hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', copy: '\u00a9', reg: '\u00ae', trade: '\u2122',
  euro: '\u20ac', pound: '\u00a3', yen: '\u00a5', cent: '\u00a2', deg: '\u00b0', middot: '\u00b7',
  bull: '\u2022', laquo: '\u00ab', raquo: '\u00bb', eacute: '\u00e9', egrave: '\u00e8', agrave: '\u00e0',
  ccedil: '\u00e7', uuml: '\u00fc', ouml: '\u00f6', auml: '\u00e4', ntilde: '\u00f1', iexcl: '\u00a1',
  iquest: '\u00bf', shy: '', times: '\u00d7', divide: '\u00f7', frac12: '\u00bd', sect: '\u00a7', para: '\u00b6'
};

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => { const cp = parseInt(h, 16); return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m; })
    .replace(/&#(\d+);/g, (m, d) => { const cp = parseInt(d, 10); return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m; })
    .replace(/&([a-z]+);/gi, (m, name) => { const k = name.toLowerCase(); return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, k) ? NAMED_ENTITIES[k] : m; });
}

function stripHtml(html) {
  return decodeEntities(String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collectBody(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const mime = String(payload.mimeType || '').toLowerCase();
  if (payload.body && payload.body.data) {
    let txt = '';
    try { txt = Buffer.from(String(payload.body.data), 'base64url').toString('utf8'); } catch (_) { txt = ''; }
    if (mime === 'text/plain') return txt.trim();
    if (mime === 'text/html') return stripHtml(txt);
  }
  if (Array.isArray(payload.parts)) {
    for (const p of payload.parts) {
      if (String(p.mimeType || '').toLowerCase() === 'text/plain') {
        const t = collectBody(p);
        if (t) return t;
      }
    }
    for (const p of payload.parts) {
      const t = collectBody(p);
      if (t) return t;
    }
  }
  return '';
}

function messageToEmail(msg) {
  const payload = (msg && msg.payload) || {};
  const headers = payload.headers || [];
  const from = parseAddress(decodeEncodedWords(headerValue(headers, 'From')));
  const subject = decodeEncodedWords(headerValue(headers, 'Subject')) || '(no subject)';
  let body = collectBody(payload);
  if (!body) body = String((msg && msg.snippet) || '').trim();
  const dateHeader = headerValue(headers, 'Date');
  const internal = Number(msg && msg.internalDate);
  const receivedAt = Number.isFinite(internal) && internal > 0 ? internal : (Date.parse(dateHeader) || Date.now());
  const precedence = headerValue(headers, 'Precedence').toLowerCase();
  const autoSub = headerValue(headers, 'Auto-Submitted').toLowerCase();
  const bulk = Boolean(headerValue(headers, 'List-Unsubscribe') || headerValue(headers, 'List-Id') || precedence === 'bulk' || precedence === 'list' || (autoSub && autoSub !== 'no'));
  return {
    gmailMessageId: String(msg.id || ''),
    gmailThreadId: String(msg.threadId || ''),
    gmailMessageIdHeader: headerValue(headers, 'Message-ID'),
    fromName: from.name || 'Unknown sender',
    fromEmail: from.email || '',
    subject: subject.slice(0, 160),
    body: body.slice(0, 3000),
    receivedAt,
    bulk
  };
}

function cleanHeader(v) {
  return String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim();
}

function encodeHeaderText(v) {
  const s = String(v == null ? '' : v);
  if (!/[^\x20-\x7E]/.test(s)) return s;
  return '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
}

function buildRawReply({ to, subject, body, inReplyTo, references, plain }) {
  const cleanSubject = cleanHeader(subject) || '(no subject)';
  const subj = plain ? cleanSubject : (/^re:\s*/i.test(cleanSubject) ? cleanSubject : ('Re: ' + cleanSubject));
  const lines = [];
  const cleanTo = cleanHeader(to);
  if (cleanTo) lines.push('To: ' + cleanTo);
  lines.push('Subject: ' + encodeHeaderText(subj));
  const cleanInReplyTo = cleanHeader(inReplyTo);
  const cleanReferences = cleanHeader(references);
  if (cleanInReplyTo) lines.push('In-Reply-To: ' + cleanInReplyTo);
  if (cleanReferences) lines.push('References: ' + cleanReferences);
  lines.push('MIME-Version: 1.0');
  lines.push('Content-Type: text/plain; charset="UTF-8"');
  lines.push('Content-Transfer-Encoding: base64');
  lines.push('');
  const b64 = Buffer.from(String(body || ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  lines.push(b64);
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

module.exports = {
  SCOPES,
  endpoints,
  randomState,
  buildAuthUrl,
  exchangeCode,
  ensureAccessToken,
  getProfileEmail,
  listUnreadMessages,
  getMessage,
  sendReply,
  markRead,
  revokeToken,
  messageToEmail,
  buildRawReply,
  parseAddress,
  collectBody,
  decodeEncodedWords,
  decodeEntities,
  encodeHeaderText
};
