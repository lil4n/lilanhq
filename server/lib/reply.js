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

/* ---------- Low-level AI call (multi-provider, see server/lib/ai.js) ---------- */

const aiLib = require('./ai');

async function geminiGenerate(prompt, settings, opts) {
  return aiLib.generate(prompt, settings, opts);
}

function aiModelLabel(settings) {
  const p = aiLib.providerOf(settings);
  const model = String((settings && settings.model) || '').trim() || p.defaultModel;
  return p.label + (model ? ' (' + model + ')' : '');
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

/* 10 distinct full reply bodies per rating (selected by variant % 10), combined with a tone-specific opener. */
const REVIEW_BODIES = {
  5: [
    "We're thrilled you had such a great experience at {b}. Thank you for choosing us - we hope to see you again soon!",
    "It's wonderful to know you felt so well looked after at {b}. Your kind words mean a lot to the whole team - see you next time!",
    "Reviews like yours make our day at {b}. We'll pass your kind words on to everyone - thanks again!",
    "We're so glad everything went smoothly at {b}. Thank you for taking the time to share this - we look forward to welcoming you back!",
    "Hearing that you had such a great visit to {b} really made us smile. Thanks for the lovely feedback - see you soon!",
    "We're delighted you were happy with the service at {b}. Thank you for recommending us - we really appreciate it!",
    "Thanks a million for the wonderful review of {b}. It's a pleasure looking after you - hope to see you again soon!",
    "We're really grateful for your kind words about {b}. The team loved reading this - thanks again for choosing us!",
    "It's great to hear you enjoyed your visit to {b}. Thank you for the five stars - we hope to welcome you back soon!",
    "We're over the moon that you had such a positive experience at {b}. Thanks for sharing it - we look forward to seeing you again!"
  ],
  4: [
    "We're really glad you enjoyed your visit to {b}, and we'd love to earn that fifth star next time. Hope to see you again soon!",
    "It's great to hear you had a good experience at {b} - thank you for the feedback. We'll keep working to make the next visit a five-star one!",
    "Thanks for the lovely review of {b}. We're pleased you were happy with the service and hope to see you again soon!",
    "We appreciate you taking the time to review {b}. It's great to know you had a good visit - we look forward to making the next one even better!",
    "Thank you for the four stars and the kind words about {b}. If there's anything we could have done to make it five, just let us know - we'd love to hear.",
    "We're happy you had a good visit to {b}. Thanks for the review - we hope to welcome you back soon and earn that extra star!",
    "Thanks for reviewing {b}! We're glad you were pleased with the service and we'll keep improving so the next visit is even better.",
    "We really appreciate your feedback about {b}. Glad to hear it went well - see you next time!",
    "Thank you for sharing your experience at {b}. We're pleased you had a good visit and hope to see you again soon!",
    "It was great to look after you at {b}. Thanks for the review - we'll do our best to make your next visit a five-star one!"
  ],
  3: [
    "We're glad parts of your visit went well, but we're sorry we didn't get everything right at {b}. If you'd like to tell us more, please call us{p}.",
    "We're sorry not every part of your visit to {b} met expectations. We'd appreciate hearing more - please call us{p}.",
    "Thank you for the honest feedback about {b}. We're always working to improve, and we'd welcome the chance to hear more - call us{p}.",
    "We appreciate you taking the time to review {b}. We're sorry it wasn't a five-star visit - if you'd like to tell us what could be better, please call us{p}.",
    "Thanks for the feedback. We're sorry your visit to {b} was only okay - we'd like to do better next time. Feel free to call us{p} to tell us more.",
    "We're sorry your experience at {b} didn't fully hit the mark. We take feedback like this seriously - please call us{p} so we can learn from it.",
    "Thank you for letting us know how your visit to {b} went. We're sorry it wasn't perfect, and we'd be grateful for the chance to hear more - call us{p}.",
    "We're glad you came to {b}, but sorry we didn't get everything right. If you have a moment, please call us{p} and tell us what we could improve.",
    "Thanks for your honest review of {b}. We're sorry it was an average visit - we'd love to hear how we could make it better, so please call us{p}.",
    "We appreciate your feedback about {b}. We're sorry it wasn't the experience you hoped for - please call us{p} and we'll listen carefully."
  ],
  2: [
    "We're sorry your experience at {b} fell short of what you expected. We'd like to put this right - please call us{p} so we can talk it through.",
    "We're sorry we didn't get things right at {b}. We'd appreciate the chance to put it right - please call us{p}.",
    "Thank you for telling us about your visit to {b} - we're sorry it wasn't up to standard. Please call us{p} so we can sort this out for you.",
    "We're disappointed to hear your visit to {b} didn't go well. We take this seriously and would like to fix it - please call us{p}.",
    "We're sorry to read that you weren't happy with your experience at {b}. We'd really like the chance to make it right - please call us{p}.",
    "Thank you for the feedback - we're sorry we let you down at {b}. If you can spare a minute, please call us{p} so we can put things right.",
    "We're sorry your visit to {b} wasn't what you hoped for. We'd like to learn from this and make it right - please call us{p}.",
    "We apologise that your experience at {b} fell short. Please call us{p} so we can hear what happened and put it right.",
    "We're sorry to hear this - it's not the experience we want anyone to have at {b}. Please call us{p} so we can make it right.",
    "Thank you for letting us know. We're sorry we disappointed you at {b} - please call us{p} and we'll do our best to fix it."
  ],
  1: [
    "That isn't the standard we want at {b}. Please call us{p} so we can put things right.",
    "This falls short of the standard we expect at {b}. We'd really appreciate the chance to make it right - please call us{p}.",
    "We're very sorry about your experience at {b}. We take this seriously - please call us{p} so we can listen and put things right.",
    "We sincerely apologise for what happened at {b}. We'd like to make it right - please call us{p} to talk it through.",
    "We're truly sorry to read this. It's not how we want anyone to leave {b} - please call us{p} so we can put things right.",
    "We're so sorry your visit to {b} went this way. We'd like to make amends - please call us{p} and ask for the manager.",
    "Please accept our sincere apologies for your experience at {b}. We'd welcome the chance to put things right - call us{p}.",
    "We're very sorry we let you down at {b}. This isn't the service we aim for - please call us{p} so we can sort it out.",
    "We're really sorry about your visit to {b}. We'd like to hear what happened and make it right - please call us{p}.",
    "We apologise unreservedly for your experience at {b}. Please call us{p} so we can put things right personally."
  ]
};

function templateReply(review, settings, variant) {
  const rating = Math.max(1, Math.min(5, Math.round(Number(review.rating) || 5)));
  const tone = TONES.has(settings.tone) ? settings.tone : 'friendly';
  const v = Math.abs(Math.floor(Number(variant) || 0));
  const openers = OPENERS[rating][tone];
  const o = Math.floor(v / 10) % openers.length;
  const b = v % 10;
  const first = firstNameOf(review.author);
  const biz = String(settings.businessName || 'our business').trim() || 'our business';
  const phone = String(settings.phone || '').trim();
  const phonePart = phone ? ' on ' + phone : '';
  const n = first || 'there';
  const fill = (s) => s.replace(/\{n\}/g, n).replace(/\{b\}/g, biz).replace(/\{p\}/g, phonePart);
  const body = fill(openers[o]) + ' ' + fill(REVIEW_BODIES[rating][b]);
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
      return { draft, source: 'ai', note: 'Drafted with ' + aiModelLabel(settings) };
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
  aiModelLabel,
  aiErrorLabel,
  templateReply,
  buildPrompt,
  aiReply,
  draftReply
};
