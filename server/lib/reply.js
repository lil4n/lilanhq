'use strict';
/* Shared AI helper + Review Responder templates.
 * A key is ONLY used if the business pastes one into Settings (or REVIEW_AI_KEY env is set).
 * We never fall back to the machine's general GOOGLE_API_KEY automatically.
 */

const TONES = new Set(['friendly', 'professional', 'warm', 'casual']);

function firstNameOf(author) {
  const name = String(author || '').trim();
  if (!name) return '';
  return name.split(/\s+/)[0];
}

function joinSignature(body, settings) {
  const sig = String(settings.signature || '').trim();
  return sig ? body + '\n\n' + sig : body;
}

function cleanAiText(raw) {
  let t = String(raw || '').trim();
  t = t.replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, '').trim();
  t = t.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return t;
}

/* ---------- Low-level Gemini call ---------- */

async function geminiGenerate(prompt, settings, opts) {
  const fetchImpl = (opts && opts.fetchImpl) || globalThis.fetch;
  const key = String(settings.aiKey || '').trim();
  if (!key) throw Object.assign(new Error('No AI key saved'), { status: 0, noKey: true });
  const model = String(settings.model || 'gemini-3.1-flash-lite').trim() || 'gemini-3.1-flash-lite';
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: opts && opts.temperature !== undefined ? opts.temperature : 0.7,
      maxOutputTokens: (opts && opts.maxOutputTokens) || 400
    }
  };
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts && opts.timeoutMs ? opts.timeoutMs : 25000)
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || ('HTTP ' + res.status);
    throw Object.assign(new Error(msg.slice(0, 180)), { status: res.status });
  }
  const parts = json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
  const raw = Array.isArray(parts) ? parts.map((p) => p.text || '').join('') : '';
  const out = cleanAiText(raw);
  if (!out) throw Object.assign(new Error('AI returned an empty reply'), { status: 0 });
  return out;
}

function aiErrorLabel(err) {
  if (!err) return 'error';
  if (err.name === 'TimeoutError') return 'timeout';
  return err.status ? 'HTTP ' + err.status : 'error';
}

/* ---------- Review reply templates (two phrasing variants so Regenerate visibly changes the draft) ---------- */

const OPENERS = {
  5: {
    friendly: ['Thank you so much for the lovely review, {n}!', 'We really appreciate the kind words, {n} - thank you!'],
    professional: ['Thank you for taking the time to share such positive feedback, {n}.', 'We are very grateful for your positive feedback, {n}.'],
    warm: ['What a lovely thing to read - thank you, {n}!', 'This really made our day - thank you so much, {n}!'],
    casual: ['Thanks a million for the kind words, {n}!', 'Cheers for the lovely review, {n}!']
  },
  4: {
    friendly: ['Thanks so much for the review, {n}!', 'We really appreciate you taking the time to review us, {n}!'],
    professional: ['Thank you for your feedback, {n}.', 'We appreciate you taking the time to share your feedback, {n}.'],
    warm: ['Thank you for taking the time to review us, {n}!', 'It was lovely to read your review - thank you, {n}!'],
    casual: ['Cheers for the review, {n}!', 'Thanks for taking the time to review us, {n}!']
  },
  3: {
    friendly: ['Thank you for your honest feedback, {n}.', 'We appreciate you taking the time to share your feedback, {n}.'],
    professional: ['Thank you for your feedback, {n}.', 'We appreciate your feedback, {n}.'],
    warm: ['Thank you for being honest with us, {n}.', 'We appreciate you telling us how your visit went, {n}.'],
    casual: ['Thanks for the honest feedback, {n}.', 'Cheers for being honest with us, {n}.']
  },
  2: {
    friendly: ['Thank you for letting us know, {n}.', "We're sorry to hear this, {n} - thank you for telling us."],
    professional: ['Thank you for your feedback, {n}.', 'We appreciate you bringing this to our attention, {n}.'],
    warm: ["We're sorry to hear this, {n} - thank you for telling us.", 'Thank you for letting us know, {n}.'],
    casual: ['Ah, sorry we let you down, {n}.', 'Sorry to hear this, {n}.']
  },
  1: {
    friendly: ["We're really sorry to hear about your experience, {n}.", "We're very sorry to read about your visit, {n} - thank you for letting us know."],
    professional: ['We are very sorry to read about your experience, {n}.', 'We are sorry to hear that your visit fell short, {n}.'],
    warm: ["We're truly sorry, {n} - thank you for telling us.", "We're so sorry to hear about your experience, {n}."],
    casual: ['So sorry to hear this, {n}.', 'Really sorry about this, {n}.']
  }
};

const BODIES = {
  5: ["We're thrilled you had such a great experience at {b}.", "It's wonderful to know you felt so well looked after at {b}."],
  4: ["We're really glad you enjoyed your visit to {b}, and we'd love to earn that fifth star next time.", "It's great to hear you had a good visit to {b} - we'll keep working to make the next one a five-star one."],
  3: ["We're glad parts of your visit went well, but we're sorry we didn't get everything right at {b}. If you'd like to tell us more, please call us{p}.", "We're sorry not every part of your visit to {b} met expectations. If you'd like to tell us more, please call us{p}."],
  2: ["We're sorry your experience at {b} fell short of what you expected. We'd like to put this right - please call us{p} so we can talk it through.", "We're sorry we didn't get things right at {b}. We'd appreciate the chance to put it right - please call us{p}."],
  1: ["That isn't the standard we want at {b}. Please call us{p} so we can put things right.", "This falls short of the standard we expect at {b}. We'd really appreciate the chance to make it right - please call us{p}."]
};

const CLOSERS = {
  5: ['Hope to see you again soon!', 'We look forward to welcoming you back!', 'Thanks again for choosing us!'],
  4: ['Hope to see you again soon!', 'We look forward to seeing you again!', 'Thanks again for the kind words!'],
  3: ['Thank you for helping us improve.', 'We hope to do better for you next time.', 'We hope to see you again soon.'],
  2: ['Thank you for letting us know.', 'We appreciate you giving us the chance to fix this.', 'We hope to hear from you soon.'],
  1: ['Thank you for letting us know.', 'We appreciate you taking the time to tell us.', 'We hope to have the chance to make things right.']
};

function templateReply(review, settings, variant) {
  const rating = Math.max(1, Math.min(5, Math.round(Number(review.rating) || 5)));
  const tone = TONES.has(settings.tone) ? settings.tone : 'friendly';
  const v = Math.abs(Math.floor(Number(variant) || 0));
  const o = v % 2;
  const b = Math.floor(v / 2) % 2;
  const c = Math.floor(v / 4) % 3;
  const first = firstNameOf(review.author);
  const biz = String(settings.businessName || 'our business').trim() || 'our business';
  const phone = String(settings.phone || '').trim();
  const phonePart = phone ? ' on ' + phone : '';
  const n = first || 'there';
  const fill = (s) => s.replace(/\{n\}/g, n).replace(/\{b\}/g, biz).replace(/\{p\}/g, phonePart);
  const body = fill(OPENERS[rating][tone][o]) + ' ' + fill(BODIES[rating][b]) + ' ' + CLOSERS[rating][c];
  return joinSignature(body, settings);
}

function buildPrompt(review, settings) {
  const rating = Math.max(1, Math.min(5, Math.round(Number(review.rating) || 5)));
  const sig = String(settings.signature || '').trim();
  const rules = String(settings.rules || '').trim();
  const lines = [
    'You are writing a public reply to a customer review for a local business.',
    '',
    'Business: ' + (settings.businessName || ''),
    'Tone: ' + (settings.tone || 'friendly'),
    sig ? 'End the reply with this exact sign-off: ' + sig : 'No sign-off is needed.',
    rules ? 'Rules the reply must follow: ' + rules : '',
    '',
    'Write ONE reply to the review below. Match the language of the review. Be specific and human; never sound like a generic template. Keep it concise. Output only the reply text - no quotation marks, no labels, no extra commentary.',
    '',
    'Reviewer: ' + (review.author || 'Anonymous'),
    'Rating: ' + rating + ' out of 5',
    'Review: ' + (review.text || '')
  ];
  return lines.filter((l) => l !== '').join('\n');
}

async function aiReply(review, settings, opts) {
  let out = await geminiGenerate(buildPrompt(review, settings), settings, opts);
  const sig = String(settings.signature || '').trim();
  if (sig && out.toLowerCase().indexOf(sig.toLowerCase()) === -1) {
    out = out + '\n\n' + sig;
  }
  return out;
}

async function draftReply(review, settings, opts) {
  const variant = opts && opts.variant ? opts.variant : 0;
  if (String(settings.aiKey || '').trim()) {
    try {
      const draft = await aiReply(review, settings, opts);
      return { draft, source: 'ai', note: 'Drafted with ' + (settings.model || 'Gemini') };
    } catch (err) {
      return {
        draft: templateReply(review, settings, variant),
        source: 'template',
        note: 'AI failed (' + aiErrorLabel(err) + ') - used smart template'
      };
    }
  }
  return { draft: templateReply(review, settings, variant), source: 'template', note: 'Smart template (no AI key needed)' };
}

module.exports = {
  TONES,
  firstNameOf,
  joinSignature,
  cleanAiText,
  geminiGenerate,
  aiErrorLabel,
  templateReply,
  buildPrompt,
  aiReply,
  draftReply
};
