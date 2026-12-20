'use strict';
/* Zero-dependency Web Push (RFC 8030 / RFC 8291 aes128gcm + VAPID RFC 8292). */
const crypto = require('node:crypto');

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()) };
}

function privateKeyFromVapid(privateKeyB64, publicKeyB64) {
  const pub = Buffer.from(publicKeyB64, 'base64url');
  const jwk = {
    kty: 'EC', crv: 'P-256',
    x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)),
    d: privateKeyB64
  };
  return crypto.createPrivateKey({ key: jwk, format: 'jwk' });
}

function vapidJwt(endpoint, publicKey, privateKey, subject, nowSec) {
  const aud = new URL(endpoint).origin;
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64url(JSON.stringify({ aud, exp: (nowSec || Math.floor(Date.now() / 1000)) + 12 * 3600, sub: subject || 'mailto:hello@lilanhq.local' }));
  const input = header + '.' + payload;
  const key = privateKeyFromVapid(privateKey, publicKey);
  const sig = crypto.sign('sha256', Buffer.from(input, 'utf8'), { key, dsaEncoding: 'ieee-p1363' });
  return input + '.' + b64url(sig);
}

function encryptPayload(payload, uaPublicB64, authSecretB64) {
  const uaPublic = Buffer.from(uaPublicB64, 'base64url');
  const authSecret = Buffer.from(authSecretB64, 'base64url');
  const as = crypto.createECDH('prime256v1');
  as.generateKeys();
  const asPublic = as.getPublicKey();
  const shared = as.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  // Node: hkdfSync(digest, ikm, salt, info, keylen) == HKDF-Extract(salt, ikm) + HKDF-Expand(prk, info)
  // RFC 8291: PRK_key = HKDF-Extract(auth_secret, ecdh_secret); key = HKDF-Expand(PRK_key, key_info, 32)
  const prkKey = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const salt = crypto.randomBytes(16);
  // RFC 8188: PRK = HKDF-Extract(salt, key); CEK/NONCE = HKDF-Expand(PRK, info, len)
  const cek = Buffer.from(crypto.hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));
  const plaintext = Buffer.from(String(payload), 'utf8');
  const record = Buffer.concat([plaintext, Buffer.from([2])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const enc = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, enc]);
}

async function sendPush(subscription, payloadObj, vapid, fetchImpl) {
  const f = fetchImpl || fetch;
  const endpoint = subscription && subscription.endpoint;
  const keys = (subscription && subscription.keys) || {};
  if (!endpoint || !keys.p256dh || !keys.auth) return { ok: false, status: 0, error: 'Invalid subscription.' };
  let body;
  try {
    body = encryptPayload(JSON.stringify(payloadObj || {}), keys.p256dh, keys.auth);
  } catch (err) {
    return { ok: false, status: 0, error: 'Encryption failed: ' + err.message };
  }
  let jwt;
  try {
    jwt = vapidJwt(endpoint, vapid.publicKey, vapid.privateKey);
  } catch (err) {
    return { ok: false, status: 0, error: 'VAPID signing failed: ' + err.message };
  }
  try {
    const res = await f(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'content-encoding': 'aes128gcm',
        'ttl': '86400',
        'urgency': 'high',
        'authorization': 'vapid t=' + jwt + ', k=' + vapid.publicKey
      },
      body
    });
    let text = '';
    try { text = await res.text(); } catch (_) {}
    return { ok: res.ok, status: res.status, body: text.slice(0, 200) };
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  }
}

module.exports = { generateVapidKeys, vapidJwt, encryptPayload, sendPush };
