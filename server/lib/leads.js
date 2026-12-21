'use strict';
/* Lead Catcher: temperature scoring + first reply + follow-up (template or AI). */
const { TONES, firstNameOf, joinSignature, geminiGenerate, aiErrorLabel, aiModelLabel } = require('./reply');

const HOT_RE = /(\burgent\b|\basap\b|\btoday\b|\btonight\b|\btomorrow\b|\bthis week\b|\bemergency\b|\bpain\b|\btoothache\b|\bchipped\b|\bbroken\b|\bbleeding\b|\bswelling\b|\bleak\b|\bstraight away\b|\bright away\b)/;
const COLD_RE = /(\bnext year\b|\blater this year\b|\bin a few months\b|\bsomeday\b|\bjust looking\b|\bjust browsing\b|\bno rush\b|\bnot in a hurry\b|\bno hurry\b|\bideas\b|\bcurious\b)/;

function temperatureOf(lead) {
  const raw = String((lead && lead.message) || '').toLowerCase();
  if (/\b(no rush|not in a hurry|no hurry|not urgent)\b/.test(raw)) return 'cold';
  const hotText = raw.replace(/\b(not|no)\s+(urgent|emergency|pain|toothache|chipped|broken|bleeding|swelling|leak)\b/g, ' ');
  if (HOT_RE.test(hotText)) return 'hot';
  if (COLD_RE.test(raw)) return 'cold';
  return 'warm';
}

function toneWord(settings) {
  return TONES.has(settings.tone) ? settings.tone : 'friendly';
}

/* 10 distinct first-reply bodies per temperature; {biz} is filled per business. */
const LEAD_BODIES = {
  hot: [
    'Thanks for reaching out to {biz}! It sounds like you need us soon - we would be glad to help. Could you tell us a little more about what is going on and the best number to reach you on? We will do our best to get you in as quickly as possible.',
    'Thanks for getting in touch with {biz} - we can see this is urgent and we would like to help quickly. Could you reply with a bit more detail about the problem and the best number to call you on? We will do our best to fit you in as soon as we can.',
    'Thanks for contacting {biz}! It sounds like you need help soon, so let us get you in quickly. Could you tell us a bit more about the problem and the best number to call you on?',
    'We have got your message and we can see it is urgent - {biz} would like to help straight away. What exactly is happening, and what is the best number to reach you on?',
    'Thanks for messaging {biz}! This sounds urgent, so we are on it. Could you share a couple more details and the best number to call you back on? We will get you booked in as soon as we can.',
    'We can see you need help quickly at {biz}. Send us a little more detail about the problem and the best number to reach you, and we will do our best to get someone to you as soon as possible.',
    'Thanks for reaching out - {biz} is here to help. It sounds urgent, so could you tell us what has happened and the best number to call you on? We will get back to you as a priority.',
    'Sorry to hear you are dealing with this - {biz} can help. Could you reply with a few more details and a number we can reach you on? We will fit you in as soon as we can.',
    'Thanks for the message! Since this is urgent, {biz} will treat it as a priority. What exactly do you need, and what is the best number to call you on?',
    'We have seen your message at {biz} and want to help right away. Could you tell us a bit more about the problem and the best number to reach you on so we can get you in quickly?'
  ],
  warm: [
    'Thanks for your message! We would love to help at {biz}. To point you in the right direction, could you let us know a bit more about what you are looking for and when you would ideally like to come in?',
    'Thanks for getting in touch with {biz}! To help us point you in the right direction, could you tell us a little more about what you need and when you would ideally like to come in?',
    'Thanks for reaching out to {biz}! Could you tell us a little more about what you are looking for and when you would ideally like to come in? We will point you in the right direction.',
    'Thanks for contacting {biz} - we would be happy to help. Could you share a bit more about what you need and roughly when you would like it done?',
    'Thanks for your enquiry! At {biz} we would love to help. What exactly are you looking for, and when would suit you best?',
    'Great to hear from you! Could you tell us a little more about what you need at {biz} and when you would ideally like to book it in?',
    'Thanks for messaging {biz}! So we can help properly, could you tell us a bit more about the job and when you would ideally like us to come out?',
    'Thanks for reaching out - {biz} would be glad to help. Could you let us know a little more about what you are after and when you would like it done?',
    'Thanks for your message to {biz}! Tell us a little more about what you need and when suits you, and we will take it from there.',
    'We would love to help at {biz}! Could you give us a bit more detail about what you are looking for and when you would ideally like to come in?'
  ],
  cold: [
    'Thanks for getting in touch with {biz}! No rush at all - we are happy to help whenever you are ready. Would you like us to send over some general information, or would a quick call with the team be useful?',
    'Thanks for your message to {biz}! There is no pressure at all - whenever you are ready, we are here to help. Would you like some general information to look over, or would you prefer a quick call with the team?',
    'Thanks for your message to {biz}! No rush at all - take your time. Whenever you are ready, we can send over some general information or arrange a quick call with the team.',
    'Thanks for thinking of {biz}! There is no hurry - take your time. If it would help, we can send over some general information or have a quick chat whenever suits you.',
    'Thanks for reaching out to {biz}! No pressure at all. Whenever you are ready, we can send some general information your way or arrange a call with the team.',
    'Thanks for your enquiry! At {biz} we are happy to help whenever the time is right. Would you like some general information for now, or a quick call to talk it through?',
    'Thanks for getting in touch - no rush at all. {biz} is here whenever you are ready; we can send over some general information or set up a quick call with the team.',
    'Thanks for your message! There is no hurry at {biz}. Take your time, and when you are ready we can send some general information or arrange a quick call.',
    'Thanks for contacting {biz}! No pressure - just let us know when the time is right. In the meantime, we can send some general information or arrange a quick chat.',
    'Thanks for reaching out to {biz}! Whenever you are ready, we would be glad to help - we can send over some general information or arrange a quick call with the team.'
  ]
};

function templateLeadReply(lead, settings, variant) {
  const v = Math.abs(Math.floor(Number(variant) || 0));
  const g = Math.floor(v / 10) % 2;
  const b = v % 10;
  const first = firstNameOf(lead.name);
  const name = first || 'there';
  const tone = toneWord(settings);
  const hi0 = tone === 'professional' ? 'Dear ' + name + ',' : (tone === 'casual' ? 'Hey ' + name + ',' : 'Hi ' + name + ',');
  const hi1 = tone === 'professional' ? 'Hello ' + name + ',' : (tone === 'casual' ? 'Hi ' + name + ',' : 'Hello ' + name + ',');
  const hi = g === 0 ? hi0 : hi1;
  const biz = String(settings.businessName || 'our business').trim() || 'our business';
  const temp = temperatureOf(lead);
  const body = LEAD_BODIES[temp][b].replace(/\{biz\}/g, biz);
  return joinSignature(hi + '\n\n' + body, settings);
}

/* 10 distinct follow-up bodies. */
const FOLLOW_UP_BODIES = [
  'Just following up on your enquiry with {biz} - we would still love to help. If you would like to go ahead or have any questions, simply reply here{call}.',
  'I wanted to check in on your enquiry with {biz} to see if you still need a hand. If you would like to go ahead or have any questions, just reply here{call}.',
  'A quick follow-up on your enquiry with {biz} - are you still looking for help? Just reply here{call} and we will pick things up.',
  'Hope you do not mind me checking in about your enquiry with {biz}. If you would still like a hand, reply to this message{call} and we will take it from there.',
  'Just a quick note to see how you are getting on with your enquiry to {biz}. If you would like to go ahead, simply reply here{call} - we would be glad to help.',
  'I hope you do not mind the nudge - I wanted to see if your enquiry with {biz} is still open. Whenever you are ready, just reply here{call}.',
  'Checking back in on your message to {biz}. If you still need a hand, reply here{call} and we will get things moving for you.',
  'Just circling back on your enquiry with {biz} - no pressure at all. If you would like to go ahead or have any questions, reply here{call}.',
  'I wanted to follow up on your enquiry with {biz}. If you would like to take it further, just reply to this message{call} - we are happy to help.',
  'Hope all is well - I am just following up on your enquiry with {biz}. If you still need a hand, reply here{call} and we will pick it up straight away.'
];

function templateFollowUp(lead, settings, variant) {
  const v = Math.abs(Math.floor(Number(variant) || 0)) % 10;
  const first = firstNameOf(lead.name);
  const hi = 'Hi ' + (first || 'there') + ',';
  const biz = String(settings.businessName || 'our business').trim() || 'our business';
  const phone = String(settings.phone || '').trim();
  const callPart = phone ? ' or call us on ' + phone : '';
  const body = FOLLOW_UP_BODIES[v].replace(/\{biz\}/g, biz).replace(/\{call\}/g, callPart);
  return joinSignature(hi + '\n\n' + body, settings);
}

function buildLeadPrompt(lead, settings) {
  const sig = String(settings.signature || '').trim();
  const rules = String(settings.rules || '').trim();
  const temp = temperatureOf(lead);
  const lines = [
    'You are writing the first reply to a new customer enquiry for a local business.',
    '',
    'Business: ' + (settings.businessName || ''),
    'Tone: ' + (settings.tone || 'friendly'),
    'Lead temperature: ' + temp + ' (hot = wants help urgently, warm = interested soon, cold = just looking / no rush)',
    sig ? 'End the reply with this exact sign-off: ' + sig : 'No sign-off is needed.',
    rules ? 'Rules the reply must follow: ' + rules : '',
    '',
    'Write ONE short, friendly reply that acknowledges the enquiry and asks 1-2 simple qualifying questions (what exactly they need, when they would like to come in / best contact). Do not invent prices. Output only the message text - no labels, no quotation marks.',
    '',
    'Name: ' + (lead.name || ''),
    'Contact: ' + (lead.contact || ''),
    'Source: ' + (lead.source || ''),
    'Message: ' + (lead.message || '')
  ];
  return lines.filter((l) => l !== '').join('\n');
}

function buildFollowUpPrompt(lead, settings) {
  const sig = String(settings.signature || '').trim();
  const lines = [
    'You are writing a polite, short follow-up message to a customer who enquired at a local business a couple of days ago and has not replied yet.',
    '',
    'Business: ' + (settings.businessName || ''),
    'Tone: ' + (settings.tone || 'friendly'),
    sig ? 'End the message with this exact sign-off: ' + sig : 'No sign-off is needed.',
    '',
    'Keep it warm and low-pressure: one or two sentences, invite them to reply or call. Output only the message text - no labels, no quotation marks.',
    '',
    'Name: ' + (lead.name || ''),
    'Original enquiry: ' + (lead.message || '')
  ];
  return lines.filter((l) => l !== '').join('\n');
}

async function draftLeadReply(lead, settings, opts) {
  const temperature = temperatureOf(lead);
  const variant = opts && opts.variant ? opts.variant : 0;
  if (String(settings.aiKey || '').trim()) {
    try {
      const draft = await geminiGenerate(buildLeadPrompt(lead, settings), settings, opts);
      return { draft, source: 'ai', note: 'Drafted with ' + aiModelLabel(settings), temperature };
    } catch (err) {
      return { draft: templateLeadReply(lead, settings, variant), source: 'template', note: 'AI failed (' + aiErrorLabel(err) + ') - used smart template', temperature };
    }
  }
  return { draft: templateLeadReply(lead, settings, variant), source: 'template', note: 'Smart template (no AI key needed)', temperature };
}

async function draftLeadFollowUp(lead, settings, opts) {
  const variant = opts && opts.variant ? opts.variant : 0;
  if (String(settings.aiKey || '').trim()) {
    try {
      const draft = await geminiGenerate(buildFollowUpPrompt(lead, settings), settings, opts);
      return { draft, source: 'ai', note: 'Drafted with ' + aiModelLabel(settings) };
    } catch (err) {
      return { draft: templateFollowUp(lead, settings, variant), source: 'template', note: 'AI failed (' + aiErrorLabel(err) + ') - used smart template' };
    }
  }
  return { draft: templateFollowUp(lead, settings, variant), source: 'template', note: 'Smart template (no AI key needed)' };
}

module.exports = { temperatureOf, templateLeadReply, templateFollowUp, buildLeadPrompt, buildFollowUpPrompt, draftLeadReply, draftLeadFollowUp };
