'use strict';
/* Lead Catcher: temperature scoring + first reply + follow-up (template or AI). */
const { TONES, firstNameOf, joinSignature, geminiGenerate, aiErrorLabel } = require('./reply');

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

function templateLeadReply(lead, settings, variant) {
  const v = Math.abs(Math.floor(Number(variant) || 0));
  const g = v % 2;
  const b = Math.floor(v / 2) % 3;
  const first = firstNameOf(lead.name);
  const name = first || 'there';
  const tone = toneWord(settings);
  const hi0 = tone === 'professional' ? 'Dear ' + name + ',' : (tone === 'casual' ? 'Hey ' + name + ',' : 'Hi ' + name + ',');
  const hi1 = tone === 'professional' ? 'Hello ' + name + ',' : (tone === 'casual' ? 'Hi ' + name + ',' : 'Hello ' + name + ',');
  const hi = g === 0 ? hi0 : hi1;
  const biz = String(settings.businessName || 'our business').trim() || 'our business';
  const temp = temperatureOf(lead);
  const options = {
    hot: [
      'Thanks for reaching out to ' + biz + '! It sounds like you need us soon - we would be glad to help. Could you tell us a little more about what is going on and the best number to reach you on? We will do our best to get you in as quickly as possible.',
      'Thanks for getting in touch with ' + biz + ' - we can see this is urgent and we would like to help quickly. Could you reply with a bit more detail about the problem and the best number to call you on? We will do our best to fit you in as soon as we can.',
      'Thanks for contacting ' + biz + '! It sounds like you need help soon, so let us get you in quickly. Could you tell us a bit more about the problem and the best number to call you on?'
    ],
    cold: [
      'Thanks for getting in touch with ' + biz + '! No rush at all - we are happy to help whenever you are ready. Would you like us to send over some general information, or would a quick call with the team be useful?',
      'Thanks for your message to ' + biz + '! There is no pressure at all - whenever you are ready, we are here to help. Would you like some general information to look over, or would you prefer a quick call with the team?',
      'Thanks for your message to ' + biz + '! No rush at all - take your time. Whenever you are ready, we can send over some general information or arrange a quick call with the team.'
    ],
    warm: [
      'Thanks for your message! We would love to help at ' + biz + '. To point you in the right direction, could you let us know a bit more about what you are looking for and when you would ideally like to come in?',
      'Thanks for getting in touch with ' + biz + '! To help us point you in the right direction, could you tell us a little more about what you need and when you would ideally like to come in?',
      'Thanks for reaching out to ' + biz + '! Could you tell us a little more about what you are looking for and when you would ideally like to come in? We will point you in the right direction.'
    ]
  };
  return joinSignature(hi + '\n\n' + options[temp][b], settings);
}

function templateFollowUp(lead, settings, variant) {
  const v = Math.abs(Math.floor(Number(variant) || 0)) % 4;
  const first = firstNameOf(lead.name);
  const hi = 'Hi ' + (first || 'there') + ',';
  const biz = String(settings.businessName || 'our business').trim() || 'our business';
  const phone = String(settings.phone || '').trim();
  const callPart = phone ? ' or call us on ' + phone : '';
  const bodies = [
    'Just following up on your enquiry with ' + biz + ' - we would still love to help. If you would like to go ahead or have any questions, simply reply here' + callPart + '.',
    'I wanted to check in on your enquiry with ' + biz + ' to see if you still need a hand. If you would like to go ahead or have any questions, just reply here' + callPart + '.',
    'A quick follow-up on your enquiry with ' + biz + ' - are you still looking for help? Just reply here' + callPart + ' and we will pick things up.',
    'Hope you do not mind me checking in about your enquiry with ' + biz + '. If you would still like a hand, reply to this message' + callPart + ' and we will take it from there.'
  ];
  return joinSignature(hi + '\n\n' + bodies[v], settings);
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
      return { draft, source: 'ai', note: 'Drafted with ' + (settings.model || 'Gemini'), temperature };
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
      return { draft, source: 'ai', note: 'Drafted with ' + (settings.model || 'Gemini') };
    } catch (err) {
      return { draft: templateFollowUp(lead, settings, variant), source: 'template', note: 'AI failed (' + aiErrorLabel(err) + ') - used smart template' };
    }
  }
  return { draft: templateFollowUp(lead, settings, variant), source: 'template', note: 'Smart template (no AI key needed)' };
}

module.exports = { temperatureOf, templateLeadReply, templateFollowUp, buildLeadPrompt, buildFollowUpPrompt, draftLeadReply, draftLeadFollowUp };
