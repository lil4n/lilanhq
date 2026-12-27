import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createApp } = require('../server/server.js');
const { templateReply, aiReply, draftReply, buildPrompt } = require('../server/lib/reply.js');

const baseSettings = {
  businessName: 'Harbour Dental Studio',
  phone: '01 555 0142',
  tone: 'friendly',
  signature: 'The Harbour Dental Team',
  rules: 'Never promise refunds.',
  aiKey: '',
  model: 'gemini-3.1-flash-lite'
};

test('templateReply covers every rating and tone with name, business and sign-off', () => {
  for (let rating = 1; rating <= 5; rating++) {
    for (const tone of ['friendly', 'warm', 'professional', 'casual']) {
      const out = templateReply({ author: 'Sophie Turner', rating, text: 'Test' }, { ...baseSettings, tone });
      assert.ok(out.length > 40, `too short for ${rating}/${tone}`);
      assert.match(out, /Sophie/, `missing first name for ${rating}/${tone}`);
      assert.match(out, /Harbour Dental Studio/, `missing business for ${rating}/${tone}`);
      assert.match(out, /The Harbour Dental Team/, `missing sign-off for ${rating}/${tone}`);
      assert.ok(!/\{|\}|undefined/.test(out), `placeholder leaked for ${rating}/${tone}: ${out}`);
    }
  }
});

test('negative templates mention the phone number, positive ones do not', () => {
  for (const rating of [1, 2]) {
    const out = templateReply({ author: 'Liam Byrne', rating, text: 'Bad' }, baseSettings);
    assert.match(out, /01 555 0142/);
  }
  const five = templateReply({ author: 'Aisha Khan', rating: 5, text: 'Great' }, baseSettings);
  assert.ok(!five.includes('01 555 0142'));
});

test('templateReply handles a blank author gracefully', () => {
  const out = templateReply({ author: '', rating: 4, text: 'Nice' }, baseSettings);
  assert.match(out, /there/);
  assert.ok(!/undefined/.test(out));
});

test('buildPrompt includes business, rating, rules and review text', () => {
  const p = buildPrompt({ author: 'Mark', rating: 4, text: 'Parking was tricky' }, baseSettings);
  assert.match(p, /Harbour Dental Studio/);
  assert.match(p, /Rating: 4 out of 5/);
  assert.match(p, /Never promise refunds\./);
  assert.match(p, /Parking was tricky/);
  assert.match(p, /Mark/);
});

test('aiReply parses Gemini response, strips quotes and appends missing sign-off', async () => {
  let seen = null;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '"Thank you for the feedback, Mark - we will look into the parking!"' }] } }] })
    };
  };
  const out = await aiReply({ author: 'Mark', rating: 4, text: 'Parking was tricky' }, { ...baseSettings, aiKey: 'test-key' }, { fetchImpl: fakeFetch });
  assert.ok(seen.url.includes('gemini-3.1-flash-lite:generateContent'));
  assert.ok(seen.url.includes('key=test-key'));
  assert.equal(out, 'Thank you for the feedback, Mark - we will look into the parking!\n\nThe Harbour Dental Team');
});

test('aiReply throws with status on HTTP 429 and draftReply falls back to template', async () => {
  const fakeFetch = async () => ({ ok: false, status: 429, text: async () => JSON.stringify({ error: { message: 'quota exceeded' } }) });
  await assert.rejects(() => aiReply({ author: 'Mark', rating: 4, text: 'x' }, { ...baseSettings, aiKey: 'k' }, { fetchImpl: fakeFetch }), (e) => e.status === 429);
  const res = await draftReply({ author: 'Mark', rating: 4, text: 'Parking was tricky' }, { ...baseSettings, aiKey: 'k' }, { fetchImpl: fakeFetch });
  assert.equal(res.source, 'template');
  assert.match(res.note, /HTTP 429/);
  assert.match(res.draft, /Mark/);
});

test('draftReply without a key never calls fetch and uses template', async () => {
  let called = false;
  const fakeFetch = async () => { called = true; throw new Error('should not be called'); };
  const res = await draftReply({ author: 'Mark', rating: 5, text: 'Great' }, baseSettings, { fetchImpl: fakeFetch });
  assert.equal(called, false);
  assert.equal(res.source, 'template');
  assert.match(res.draft, /Harbour Dental Studio/);
});

/* ---------------- HTTP API ---------------- */

async function withServer(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-responder-test-'));
  const prevKey = process.env.REVIEW_AI_KEY;
  delete process.env.REVIEW_AI_KEY;
  const { server } = createApp({ dataDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevKey !== undefined) process.env.REVIEW_AI_KEY = prevKey;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function getJson(base, p) {
  const res = await fetch(base + p);
  const data = await res.json();
  return { res, data };
}

async function sendJson(base, p, method, body) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { res, data };
}

test('GET /api/health and /api/state seed five pending reviews with drafts', async () => {
  await withServer(async (base) => {
    const h = await getJson(base, '/api/health');
    assert.equal(h.res.status, 200);
    assert.equal(h.data.ok, true);
    assert.equal(h.data.mode, 'template');

    const s = await getJson(base, '/api/state');
    assert.equal(s.data.reviews.length, 5);
    assert.equal(s.data.stats.reviews.pending, 5);
    for (const r of s.data.reviews) {
      assert.ok(r.draft.length > 30, 'draft missing on ' + r.author);
      assert.equal(r.draftSource, 'template');
    }
    assert.equal(s.data.settings.hasKey, false);
    assert.ok(!('aiKey' in s.data.settings), 'aiKey must never be exposed');
    assert.equal(s.data.reviews[0].author, 'Sophie Turner');
  });
});

test('POST /api/reviews validates input and creates a template draft', async () => {
  await withServer(async (base) => {
    const bad1 = await sendJson(base, '/api/reviews', 'POST', { author: '', rating: 5, text: 'Hello' });
    assert.equal(bad1.res.status, 400);
    const bad2 = await sendJson(base, '/api/reviews', 'POST', { author: 'Ann', rating: 9, text: 'Hello' });
    assert.equal(bad2.res.status, 400);
    const bad3 = await sendJson(base, '/api/reviews', 'POST', { author: 'Ann', rating: 4.5, text: 'Hello' });
    assert.equal(bad3.res.status, 400);
    const bad4 = await sendJson(base, '/api/reviews', 'POST', { author: 'Ann', rating: 4, text: '' });
    assert.equal(bad4.res.status, 400);

    const ok = await sendJson(base, '/api/reviews', 'POST', { author: 'Emma Wilson', rating: 5, text: 'Lovely place, very kind staff.' });
    assert.equal(ok.res.status, 201);
    assert.equal(ok.data.review.author, 'Emma Wilson');
    assert.match(ok.data.review.draft, /Emma/);
    assert.equal(ok.data.review.status, 'pending');
    assert.equal(ok.data.state.stats.reviews.pending, 6);
  });
});

test('draft edit, regenerate, approve, skip, reopen and delete flow works end to end', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    const id = s0.reviews[0].id;

    const regen = await sendJson(base, '/api/reviews/' + id + '/regenerate', 'POST', {});
    assert.equal(regen.res.status, 200);
    assert.equal(regen.data.review.status, 'pending');

    const edit = await sendJson(base, '/api/reviews/' + id, 'PATCH', { draft: 'My own edited reply.' });
    assert.equal(edit.res.status, 200);
    assert.equal(edit.data.review.draft, 'My own edited reply.');
    assert.equal(edit.data.review.draftSource, 'edited');

    const approve = await sendJson(base, '/api/reviews/' + id + '/approve', 'POST', { draft: 'Final approved reply.' });
    assert.equal(approve.res.status, 200);
    assert.equal(approve.data.review.status, 'posted');
    assert.equal(approve.data.review.draft, 'Final approved reply.');
    assert.ok(approve.data.state.activity.some((a) => a.type === 'posted' && a.reviewId === id && a.reply === 'Final approved reply.'));
    assert.equal(approve.data.state.stats.reviews.posted, 1);

    const again = await sendJson(base, '/api/reviews/' + id + '/approve', 'POST', {});
    assert.equal(again.res.status, 409);
    const skipPosted = await sendJson(base, '/api/reviews/' + id + '/skip', 'POST', {});
    assert.equal(skipPosted.res.status, 409);

    const secondId = approve.data.state.reviews.find((r) => r.status === 'pending').id;
    const skip = await sendJson(base, '/api/reviews/' + secondId + '/skip', 'POST', {});
    assert.equal(skip.res.status, 200);
    assert.equal(skip.data.review.status, 'skipped');
    assert.ok(skip.data.state.activity.some((a) => a.type === 'skipped' && a.reviewId === secondId));

    const reopen = await sendJson(base, '/api/reviews/' + secondId + '/reopen', 'POST', {});
    assert.equal(reopen.res.status, 200);
    assert.equal(reopen.data.review.status, 'pending');

    const del = await sendJson(base, '/api/reviews/' + secondId, 'DELETE', {});
    assert.equal(del.res.status, 200);
    assert.ok(!del.data.state.reviews.some((r) => r.id === secondId));
    // History entries survive deleting the item.
    assert.ok(del.data.state.activity.some((a) => a.reviewId === secondId));
  });
});

test('approve rejects an empty draft', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    const id = s0.reviews[0].id;
    const res = await sendJson(base, '/api/reviews/' + id + '/approve', 'POST', { draft: '   ' });
    assert.equal(res.res.status, 400);
  });
});

test('settings update changes voice and key handling without leaking the key', async () => {
  await withServer(async (base) => {
    const put = await sendJson(base, '/api/settings', 'PUT', { businessName: 'Bright Smile Clinic', tone: 'professional', phone: '01 999 8888', signature: 'The Bright Smile Team' });
    assert.equal(put.res.status, 200);
    assert.equal(put.data.settings.businessName, 'Bright Smile Clinic');
    assert.equal(put.data.settings.tone, 'professional');
    assert.equal(put.data.settings.hasKey, false);

    const add = await sendJson(base, '/api/reviews', 'POST', { author: 'Noah Reid', rating: 5, text: 'Brilliant service.' });
    assert.match(add.data.review.draft, /Bright Smile Clinic/);
    assert.match(add.data.review.draft, /The Bright Smile Team/);

    const keyPut = await sendJson(base, '/api/settings', 'PUT', { aiKey: 'secret-test-key', model: 'gemini-3.1-flash-lite' });
    assert.equal(keyPut.data.settings.hasKey, true);
    assert.ok(!JSON.stringify(keyPut.data).includes('secret-test-key'), 'key leaked in response');
    const stateAfter = await getJson(base, '/api/state');
    assert.ok(!JSON.stringify(stateAfter.data).includes('secret-test-key'), 'key leaked in state');
    const h = await getJson(base, '/api/health');
    assert.equal(h.data.mode, 'ai');

    const clear = await sendJson(base, '/api/settings', 'PUT', { clearAiKey: true });
    assert.equal(clear.data.settings.hasKey, false);
    assert.equal((await getJson(base, '/api/health')).data.mode, 'template');
  });
});

test('demo reset restores the five sample reviews and clears history', async () => {
  await withServer(async (base) => {
    const s0 = (await getJson(base, '/api/state')).data;
    await sendJson(base, '/api/reviews/' + s0.reviews[0].id + '/approve', 'POST', { draft: 'Thanks!' });
    const reset = await sendJson(base, '/api/demo/reset', 'POST', {});
    assert.equal(reset.res.status, 200);
    assert.equal(reset.data.state.reviews.length, 5);
    assert.equal(reset.data.state.stats.reviews.pending, 5);
    assert.equal(reset.data.state.activity.length, 0);
    assert.ok(reset.data.state.reviews.every((r) => r.draft && r.draftSource === 'template'));
  });
});

test('static landing and dashboard pages are served', async () => {
  await withServer(async (base) => {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    const homeHtml = await home.text();
    assert.match(homeHtml, /LilanHQ/);
    assert.match(homeHtml, /Try the live demo/);
    assert.match(homeHtml, /href="\/demo"/);
    assert.match(homeHtml, /All-in-one front desk for local trades/);
    assert.match(homeHtml, /Documents/);
    for (const p of ['/demo', '/privacy', '/pilot']) {
      const page = await fetch(base + p);
      assert.equal(page.status, 200, p + ' should be served');
    }

    const app = await fetch(base + '/app');
    assert.equal(app.status, 200);
    const appHtml = await app.text();
    assert.match(appHtml, /Reviews Inbox/);
    assert.match(appHtml, /Approve reply/);
    assert.match(appHtml, /Demo \/ Paste mode/);

    const missing = await fetch(base + '/nope.txt');
    assert.equal(missing.status, 404);
    const apiMissing = await fetch(base + '/api/nope');
    assert.equal(apiMissing.status, 404);
  });
});
