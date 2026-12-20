'use strict';
/* Password hashing (scrypt) + stateless HMAC session tokens for the single-owner login. */
const crypto = require('node:crypto');

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 32).toString('hex');
  return { salt: s, hash };
}

function verifyPassword(password, salt, hash) {
  try {
    const got = crypto.scryptSync(String(password), String(salt), 32);
    const exp = Buffer.from(String(hash), 'hex');
    return got.length === exp.length && crypto.timingSafeEqual(got, exp);
  } catch (_) {
    return false;
  }
}

function signSession(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', String(secret)).update(body).digest('base64url');
  return body + '.' + sig;
}

function verifySession(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const i = token.lastIndexOf('.');
  if (i <= 0) return null;
  const body = token.slice(0, i);
  const sig = token.slice(i + 1);
  const exp = crypto.createHmac('sha256', String(secret)).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(exp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch (_) {
    return null;
  }
}

module.exports = { hashPassword, verifyPassword, signSession, verifySession };
