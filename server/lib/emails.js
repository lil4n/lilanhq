'use strict';
/* Email Replier: classify an incoming email, draft a reply (template or AI). */
const { TONES, firstNameOf, joinSignature, geminiGenerate, aiErrorLabel } = require('./reply');

const CATEGORY_LABELS = {
  booking: 'Booking request',
  quote: 'Quote request',
  complaint: 'Complaint',
  question: 'Question',
  other: 'General enquiry'
};

function classifyEmail(email) {
  const text = ((email.subject || '') + ' ' + (email.body || '')).toLowerCase();
  if (/(\bcomplaint\b|\bunhappy\b|\bdisappointed\b|\brefund\b|\bterrible\b|\brude\b|\bwaited\b|\bnot happy\b|\bpoor service\b|\bworst\b|\bnobody apologised\b|\bnobody apologized\b)/.test(text)) return 'complaint';
  if (/(\bbook\b|\bbooking\b|\bappointment\b|\bschedule\b|\bslots?\b|\bavailab\w*|\breserve\b|\bcome in\b|\btomorrow\b|\bnext week\b|\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)/.test(text)) return 'booking';
  if (/(\bquote\b|\bhow much\b|\bprices?\b|\bpricing\b|\bcosts?\b|\bcharge\b|\bestimate\b|\bfees?\b)/.test(text)) return 'quote';
  if (/(\?|\bhow do\b|\bdo you\b|\bcan you\b|\bcould you\b|\bwhat\b|\bwhen\b|\bwhere\b|\bquestion\b)/.test(text)) return 'question';
  return 'other';
}

function greetingFor(first, tone) {
  const n = first || 'there';
  if (tone === 'professional') return 'Dear ' + n + ',';
  if (tone === 'casual') return 'Hey ' + n + ',';
  return 'Hi ' + n + ',';
}

function templateEmailReply(email, settings, variant) {
  const category = classifyEmail(email);
  const tone = TONES.has(settings.tone) ? settings.tone : 'friendly';
  const v = Math.abs(Math.floor(Number(variant) || 0));
  const b = v % 3;
  const g = Math.floor(v / 3) % 3;
  const first = firstNameOf(email.fromName);
  const name = first || 'there';
  const biz = String(settings.businessName || 'our business').trim() || 'our business';
  const phone = String(settings.phone || '').trim();
  const phonePart = phone ? ' on ' + phone : '';
  const greetings = tone === 'professional'
    ? ['Dear ' + name + ',', 'Hello ' + name + ',', 'Good day ' + name + ',']
    : (tone === 'casual'
      ? ['Hey ' + name + ',', 'Hi ' + name + ',', 'Hello ' + name + ',']
      : ['Hi ' + name + ',', 'Hello ' + name + ',', 'Dear ' + name + ',']);
  const hi = greetings[g];
  const bodies = {
    booking: [
      'Thanks for getting in touch! We would be happy to book you in at ' + biz + '. Could you let us know which day and time suits you best? We will confirm your slot as soon as we hear back.',
      'Thanks for your email! We would be glad to get you booked in at ' + biz + '. Just reply with the day and time that suit you best and we will confirm your appointment.',
      'Thanks for your email! We can get you booked in at ' + biz + '. Could you reply with two or three times that suit you and we will confirm one of them for you?'
    ],
    quote: [
      'Thanks for your email. A member of the ' + biz + ' team will put together the exact price for you and come back to you shortly. If it is easier, feel free to call us' + phonePart + ' and we can talk it through.',
      'Thanks for reaching out. We will check the exact price for what you need at ' + biz + ' and get back to you shortly. If you would prefer to talk it through, call us' + phonePart + '.',
      'Thanks for your message. We will work out the exact price for you at ' + biz + ' and send it over shortly. If you would rather chat it through first, just call us' + phonePart + '.'
    ],
    complaint: [
      'Thank you for letting us know, and I am sorry to hear about your experience at ' + biz + '. We take this seriously and would like to look into it properly. Please call us' + phonePart + ' so we can talk it through and put things right.',
      'I am sorry to hear your experience at ' + biz + ' was not what it should have been. We would like to look into this properly - please call us' + phonePart + ' so we can talk it through and put things right.',
      'Thank you for telling us about your experience at ' + biz + ' - I am sorry it was not up to scratch. We would like to put things right, so please call us' + phonePart + ' and we will look into it for you.'
    ],
    question: [
      'Thanks for getting in touch with ' + biz + '! We have received your question and will get back to you with a full answer shortly. If it is urgent, you can reach us' + phonePart + '.',
      'Thanks for your question! We will get a proper answer from the ' + biz + ' team over to you shortly. If it is urgent, give us a call' + phonePart + ' and we will help right away.',
      'Thanks for your question! The ' + biz + ' team will get back to you with a full answer shortly. If it is urgent, feel free to call us' + phonePart + '.'
    ],
    other: [
      'Thanks for your message to ' + biz + ' - we have received it and will get back to you shortly. If it is urgent, feel free to call us' + phonePart + '.',
      'Thanks for getting in touch with ' + biz + ' - your message has arrived and we will reply as soon as we can. If it is urgent, call us' + phonePart + '.',
      'Thanks for contacting ' + biz + ' - we have your message and will reply as soon as we can. If it is urgent, you can reach us' + phonePart + '.'
    ]
  };
  return joinSignature(hi + '\n\n' + bodies[category][b], settings);
}

function buildEmailPrompt(email, settings, category) {
  const label = CATEGORY_LABELS[category] || CATEGORY_LABELS.other;
  const sig = String(settings.signature || '').trim();
  const rules = String(settings.rules || '').trim();
  const lines = [
    'You are writing a reply to a customer email for a local business.',
    '',
    'Business: ' + (settings.businessName || ''),
    'Phone: ' + (settings.phone || ''),
    'Tone: ' + (settings.tone || 'friendly'),
    'Email category: ' + label,
    sig ? 'End the reply with this exact sign-off: ' + sig : 'No sign-off is needed.',
    rules ? 'Rules the reply must follow: ' + rules : '',
    '',
    'Write ONE helpful email reply. Match the language of the email. Be specific and human, never sound like a generic template. Output only the reply body - no subject line, no labels, no quotation marks.',
    '',
    'From: ' + (email.fromName || '') + (email.fromEmail ? ' <' + email.fromEmail + '>' : ''),
    'Subject: ' + (email.subject || ''),
    'Email: ' + (email.body || '')
  ];
  return lines.filter((l) => l !== '').join('\n');
}

async function aiEmailReply(email, settings, opts) {
  const category = classifyEmail(email);
  let out = await geminiGenerate(buildEmailPrompt(email, settings, category), settings, opts);
  const sig = String(settings.signature || '').trim();
  if (sig && out.toLowerCase().indexOf(sig.toLowerCase()) === -1) out = out + '\n\n' + sig;
  return out;
}

async function draftEmailReply(email, settings, opts) {
  const category = classifyEmail(email);
  const variant = opts && opts.variant ? opts.variant : 0;
  if (String(settings.aiKey || '').trim()) {
    try {
      const draft = await aiEmailReply(email, settings, opts);
      return { draft, source: 'ai', note: 'Drafted with ' + (settings.model || 'Gemini'), category };
    } catch (err) {
      return {
        draft: templateEmailReply(email, settings, variant),
        source: 'template',
        note: 'AI failed (' + aiErrorLabel(err) + ') - used smart template',
        category
      };
    }
  }
  return { draft: templateEmailReply(email, settings, variant), source: 'template', note: 'Smart template (no AI key needed)', category };
}

module.exports = { CATEGORY_LABELS, classifyEmail, templateEmailReply, buildEmailPrompt, aiEmailReply, draftEmailReply };
