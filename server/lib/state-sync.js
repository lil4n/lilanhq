'use strict';
/* GitHub-backed state mirror: keeps the single store.json in a private GitHub repo so an ephemeral host
 * (e.g. Render free) can sleep/redeploy without losing the workspace. No dependencies - uses global fetch.
 *
 * Env:
 *   STATE_GH_REPO   owner/repo (private!)              - enables the mirror
 *   STATE_GH_TOKEN  fine-grained PAT, contents: rw     - required with the repo
 *   STATE_GH_BRANCH branch (default main)
 *   STATE_GH_PATH   file path in the repo (default lilanhq-store.json)
 *   STATE_SYNC_KEY  optional passphrase -> AES-256-GCM encrypted at rest in the repo
 *   STATE_GH_API_BASE optional (tests): default https://api.github.com
 *   STATE_SYNC_DEBOUNCE_MS optional (default 1500)
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/* Shared across instances in this process: if the last boot pull failed we refuse to push, so a misconfigured
 * key or a GitHub outage can never overwrite the good remote copy with a fresh/empty local store. */
let paused = false;
let pausedReason = '';
function setPaused(reason) { paused = !!reason; pausedReason = reason || ''; }
function isPaused() { return paused; }

function config() {
  const repo = String(process.env.STATE_GH_REPO || '').trim();
  const token = String(process.env.STATE_GH_TOKEN || '').trim();
  if (!repo || !token) return null;
  const d = Number(process.env.STATE_SYNC_DEBOUNCE_MS);
  return {
    repo,
    token,
    branch: String(process.env.STATE_GH_BRANCH || 'main').trim() || 'main',
    filePath: String(process.env.STATE_GH_PATH || 'lilanhq-store.json').trim().replace(/^\/+/, '') || 'lilanhq-store.json',
    api: String(process.env.STATE_GH_API_BASE || 'https://api.github.com').replace(/\/+$/, ''),
    key: String(process.env.STATE_SYNC_KEY || '').trim(),
    debounceMs: Number.isFinite(d) && d >= 0 ? d : 1500
  };
}

function encrypt(plain, key) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const k = crypto.scryptSync(String(key), salt, 32, { N: 16384, r: 8, p: 1 });
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return JSON.stringify({ v: 1, enc: 'aes-256-gcm', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}

function decrypt(text, key) {
  const o = JSON.parse(String(text || ''));
  if (!o || o.enc !== 'aes-256-gcm') throw new Error('state mirror is not in the encrypted format');
  const k = crypto.scryptSync(String(key), Buffer.from(o.salt, 'base64'), 32, { N: 16384, r: 8, p: 1 });
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(o.iv, 'base64'));
  d.setAuthTag(Buffer.from(o.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(o.data, 'base64')), d.final()]).toString('utf8');
}

function makeSync(dataDir, opts) {
  const o = opts || {};
  const cfg = o.config !== undefined ? o.config : config();
  const file = path.join(dataDir, 'store.json');
  if (!cfg) {
    return {
      enabled: false,
      pull: async () => ({ ok: false, skipped: true }),
      schedulePush: () => {},
      pushNow: async () => ({ ok: false, skipped: true }),
      flush: async () => ({ ok: false, skipped: true }),
      status: () => ({ enabled: false }),
      get lastError() { return ''; }
    };
  }
  const f = o.fetchImpl || fetch;
  const contentsUrl = cfg.api + '/repos/' + cfg.repo + '/contents/' + cfg.filePath.split('/').map(encodeURIComponent).join('/');
  let sha = null;
  let timer = null;
  let pushing = null;
  let dirty = false;
  let lastError = '';
  let lastPushAt = 0;
  let lastPullAt = 0;
  const headers = {
    authorization: 'Bearer ' + cfg.token,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'lilanhq-state-sync'
  };
  const timeout = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(12000) } : {});

  async function fetchSha() {
    const r = await f(contentsUrl + '?ref=' + encodeURIComponent(cfg.branch), { headers, ...timeout() });
    if (r.status === 404) { sha = null; return { ok: true, found: false }; }
    if (!r.ok) return { ok: false, status: r.status };
    const j = await r.json();
    sha = j && j.sha ? j.sha : null;
    return { ok: true, found: true, data: j };
  }

  async function pull() {
    try {
      const r = await f(contentsUrl + '?ref=' + encodeURIComponent(cfg.branch), { headers, ...timeout() });
      if (r.status === 404) { sha = null; lastPullAt = Date.now(); lastError = ''; return { ok: true, found: false }; }
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        lastError = 'GitHub pull failed (HTTP ' + r.status + ')' + (t ? ': ' + t.slice(0, 120) : '');
        return { ok: false, error: lastError };
      }
      const j = await r.json();
      if (!j || typeof j.content !== 'string' || !j.content) {
        lastError = 'GitHub state file is empty or too large for the contents API.';
        return { ok: false, error: lastError };
      }
      let text = Buffer.from(j.content.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (cfg.key) text = decrypt(text, cfg.key);
      JSON.parse(text); // must be valid JSON before it can replace the local store
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = file + '.sync.tmp';
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
      sha = j.sha || null;
      lastPullAt = Date.now();
      lastError = '';
      return { ok: true, found: true, bytes: Buffer.byteLength(text, 'utf8') };
    } catch (err) {
      lastError = 'GitHub pull failed: ' + ((err && err.message) || 'unknown error');
      return { ok: false, error: lastError };
    }
  }

  async function pushOnce() {
    if (paused) return { ok: false, error: 'State sync paused: ' + (pausedReason || 'last boot pull failed') };
    const text = fs.readFileSync(file, 'utf8');
    const payload = cfg.key ? encrypt(text, cfg.key) : text;
    const content = Buffer.from(payload, 'utf8').toString('base64');
    if (!sha) {
      const cur = await fetchSha();
      if (cur && cur.ok === false) { lastError = 'GitHub push failed (HTTP ' + cur.status + ' while reading sha)'; return { ok: false, error: lastError }; }
    }
    const body = { message: 'LilanHQ state sync ' + new Date().toISOString(), content, branch: cfg.branch };
    if (sha) body.sha = sha;
    let res = await f(contentsUrl, { method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), ...timeout() });
    if (res.status === 409 || res.status === 422) {
      // file changed elsewhere / sha missing: refresh the sha and retry once
      await fetchSha();
      const retry = { message: body.message, content, branch: cfg.branch };
      if (sha) retry.sha = sha;
      res = await f(contentsUrl, { method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(retry), ...timeout() });
    }
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      lastError = 'GitHub push failed (HTTP ' + res.status + ')' + (t ? ': ' + t.slice(0, 120) : '');
      return { ok: false, error: lastError };
    }
    const j = await res.json().catch(() => null);
    if (j && j.content && j.content.sha) sha = j.content.sha;
    lastPushAt = Date.now();
    lastError = '';
    return { ok: true };
  }

  async function flush() {
    if (!dirty) return { ok: true, skipped: true };
    if (pushing) { dirty = true; return pushing; }
    dirty = false;
    pushing = (async () => {
      try { return await pushOnce(); }
      catch (err) { dirty = true; lastError = 'GitHub push failed: ' + ((err && err.message) || 'unknown error'); return { ok: false, error: lastError }; }
      finally { pushing = null; }
    })();
    const r = await pushing;
    if (dirty) schedulePush();
    return r;
  }

  function schedulePush() {
    if (o.disabled) return;
    dirty = true;
    if (timer) return;
    timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, cfg.debounceMs);
    if (timer.unref) timer.unref();
  }

  async function pushNow() {
    dirty = true;
    if (timer) { clearTimeout(timer); timer = null; }
    return flush();
  }

  function status() {
    return { enabled: true, repo: cfg.repo, branch: cfg.branch, file: cfg.filePath, encrypted: !!cfg.key, paused, lastPushAt, lastPullAt, lastError, pending: !!dirty };
  }

  return {
    enabled: true, pull, schedulePush, pushNow, flush, status,
    get lastError() { return lastError; },
    _setSha: (s) => { sha = s || null; }
  };
}

module.exports = { config, makeSync, encrypt, decrypt, setPaused, isPaused };
