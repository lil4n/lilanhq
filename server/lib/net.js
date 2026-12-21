'use strict';
/* Outbound URL safety: blocks private, loopback, link-local and metadata addresses so that
 * owner/demo-supplied URLs (webhook, custom AI endpoint) can never be used to probe the host's
 * internal network. Set LHQ_ALLOW_PRIVATE_OUTBOUND=1 for local development/tests only. */
const net = require('node:net');
const dns = require('node:dns');

function allowPrivate() {
  return /^(1|true|yes)$/i.test(String(process.env.LHQ_ALLOW_PRIVATE_OUTBOUND || ''));
}

function isPrivateIp(ip) {
  const raw = String(ip || '').trim().toLowerCase();
  if (!raw) return true;
  const s = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (net.isIPv4(s)) {
    const p = s.split('.').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true; // link-local + cloud metadata (169.254.169.254)
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // carrier-grade NAT
    if (p[0] === 192 && p[1] === 0 && p[2] === 0) return true;
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
    if (p[0] >= 224) return true; // multicast / reserved / broadcast
    return false;
  }
  if (net.isIPv6(s)) {
    if (s === '::' || s === '::1') return true;
    if (/^f[cd]/.test(s)) return true; // fc00::/7 unique local
    if (/^fe[89ab]/.test(s)) return true; // fe80::/10 link local
    if (/^ff/.test(s)) return true; // multicast
    if (s.startsWith('64:ff9b:')) return true; // NAT64
    return false;
  }
  return true;
}

function blocked(message) {
  return Object.assign(new Error(message || 'That URL points to a private address, which is blocked.'), { status: 400, code: 'URL_BLOCKED' });
}

/* Synchronous syntax check for save-time validation: blocks non-http(s), localhost-style names
 * and literal private/loopback/metadata IPs. Full DNS resolution happens when a request is made. */
function checkPublicUrlLiteral(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (_) { throw Object.assign(new Error('Enter a valid http(s) URL.'), { status: 400 }); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw Object.assign(new Error('Only http:// and https:// URLs are allowed.'), { status: 400 });
  if (allowPrivate()) return u;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) throw blocked();
  if (net.isIP(host) && isPrivateIp(host)) throw blocked();
  return u;
}

/* Validates a user-supplied URL and resolves its hostname, rejecting any private/loopback target. */
async function assertPublicHttpUrl(raw) {
  const u = checkPublicUrlLiteral(raw);
  if (allowPrivate()) return u;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return u;
  let addrs = [];
  try { addrs = await dns.promises.lookup(host, { all: true }); } catch (_) { throw Object.assign(new Error('Could not resolve that URL.'), { status: 400 }); }
  if (!addrs || !addrs.length) throw Object.assign(new Error('Could not resolve that URL.'), { status: 400 });
  if (addrs.some((a) => isPrivateIp(a.address))) throw blocked();
  return u;
}

module.exports = { isPrivateIp, checkPublicUrlLiteral, assertPublicHttpUrl, allowPrivate };
