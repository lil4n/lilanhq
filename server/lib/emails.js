'use strict';
/* Email Replier: classify an incoming email, draft a reply (template or AI). */
const { TONES, firstNameOf, joinSignature, geminiGenerate, aiErrorLabel, aiModelLabel } = require('./reply');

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

/* 10 distinct reply bodies per category; {biz} and {phone} are filled per business. */
const EMAIL_BODIES = {
  booking: [
    'Thanks for getting in touch! We would be happy to book you in at {biz}. Could you let us know which day and time suits you best? We will confirm your slot as soon as we hear back.',
    'Thanks for your email! We would be glad to get you booked in at {biz}. Just reply with the day and time that suit you best and we will confirm your appointment.',
    'Thanks for your email! We can get you booked in at {biz}. Could you reply with two or three times that suit you and we will confirm one of them for you?',
    'Happy to help you book in at {biz}! Send us a couple of days and times that work for you and we will lock one in and confirm straight away.',
    'Thanks for reaching out! Let us know what day and time you would prefer at {biz} and we will check availability and get back to you right away.',
    'Thanks for your message - we would love to see you at {biz}. Which day works best for you, and would you prefer morning or afternoon?',
    'Thanks for getting in touch! To get you booked in at {biz}, just reply with your preferred day and time and we will take care of the rest.',
    'We would be delighted to book you in at {biz}. Could you share a few times that suit you this week? We will confirm the first one that is free.',
    'Thanks for your enquiry! Booking you in at {biz} is easy - just reply with the day and time that suits you and we will confirm it by return.',
    'Thanks for thinking of {biz}! Tell us when you would like to come in and we will find the best slot for you and confirm it straight away.'
  ],
  quote: [
    'Thanks for your email. A member of the {biz} team will put together the exact price for you and come back to you shortly. If it is easier, feel free to call us{phone} and we can talk it through.',
    'Thanks for reaching out. We will check the exact price for what you need at {biz} and get back to you shortly. If you would prefer to talk it through, call us{phone}.',
    'Thanks for your message. We will work out the exact price for you at {biz} and send it over shortly. If you would rather chat it through first, just call us{phone}.',
    'Thanks for asking about pricing at {biz}! We will put together a clear quote for you and send it over soon. If you have any details that would help, just reply - or call us{phone}.',
    'Happy to help with a price for {biz}. Tell us a little more about the job if you can, and we will get an exact quote back to you shortly. You can also call us{phone}.',
    'Thanks for getting in touch about a quote. We will look into the exact cost at {biz} and reply soon. Prefer to talk it over? Call us{phone}.',
    'Thanks for your enquiry! We will prepare a quote for you at {biz} and send it over as soon as we can. If it is easier, give us a ring{phone}.',
    'Thanks for your message - we would be glad to price that for you at {biz}. We will send the exact figure shortly, or you can call us{phone} to discuss it.',
    'Thanks for contacting {biz}. We will check what is needed and send you a clear price shortly. For a quicker chat, call us{phone}.',
    'Thanks for the enquiry! We will work out the best price for you at {biz} and come back soon. If you would like to talk it through first, call us{phone}.'
  ],
  complaint: [
    'Thank you for letting us know, and I am sorry to hear about your experience at {biz}. We take this seriously and would like to look into it properly. Please call us{phone} so we can talk it through and put things right.',
    'I am sorry to hear your experience at {biz} was not what it should have been. We would like to look into this properly - please call us{phone} so we can talk it through and put things right.',
    'Thank you for telling us about your experience at {biz} - I am sorry it was not up to scratch. We would like to put things right, so please call us{phone} and we will look into it for you.',
    'I am really sorry to hear this. That is not the service we want anyone to receive at {biz}, and we would like to put it right. Please call us{phone} so we can sort it out for you.',
    'Thank you for bringing this to our attention - I am sorry we let you down at {biz}. We take it seriously and would like to talk it through - please call us{phone}.',
    'I am sorry your experience with {biz} was disappointing. We would like the chance to fix this - please call us{phone} so we can look into what happened.',
    'Thank you for your honesty - I am sorry we did not get it right at {biz}. Please call us{phone} so we can put things right as quickly as possible.',
    'I am sorry to read this. We hold ourselves to a higher standard at {biz} and would like to put this right - please call us{phone}.',
    'Thanks for letting us know - I am sorry about your experience at {biz}. We would like to resolve this for you, so please call us{phone} and we will get on it right away.',
    'I am sorry to hear you were unhappy with your experience at {biz}. We would like to make it right - please call us{phone} so we can talk it through personally.'
  ],
  question: [
    'Thanks for getting in touch with {biz}! We have received your question and will get back to you with a full answer shortly. If it is urgent, you can reach us{phone}.',
    'Thanks for your question! We will get a proper answer from the {biz} team over to you shortly. If it is urgent, give us a call{phone} and we will help right away.',
    'Thanks for your question! The {biz} team will get back to you with a full answer shortly. If it is urgent, feel free to call us{phone}.',
    'Good to hear from you! We will check the answer to your question at {biz} and come back to you soon. In a hurry? Call us{phone}.',
    'Thanks for asking! We will find the right answer for you from the {biz} team and reply shortly. If it is urgent, ring us{phone}.',
    'Thanks for your message! We will look into your question at {biz} and get back to you as soon as we can. For anything urgent, call us{phone}.',
    'Thanks for getting in touch - we will make sure the right person at {biz} answers your question shortly. If you would prefer to talk, call us{phone}.',
    'Great question - thanks for asking! The {biz} team will get back to you with a full answer soon. If it cannot wait, call us{phone}.',
    'Thanks for your email! We will get back to you with a complete answer about {biz} shortly. If it is urgent, you can reach us{phone}.',
    'Thanks for reaching out with your question! The {biz} team will reply with a full answer as soon as we can. Need it quickly? Call us{phone}.'
  ],
  other: [
    'Thanks for your message to {biz} - we have received it and will get back to you shortly. If it is urgent, feel free to call us{phone}.',
    'Thanks for getting in touch with {biz} - your message has arrived and we will reply as soon as we can. If it is urgent, call us{phone}.',
    'Thanks for contacting {biz} - we have your message and will reply as soon as we can. If it is urgent, you can reach us{phone}.',
    'Thank you for your email - it has landed with the {biz} team and we will get back to you soon. If it is urgent, call us{phone}.',
    'Thanks for reaching out to {biz}! We will read your message and reply as soon as possible. For anything urgent, ring us{phone}.',
    'Hello and thanks for your message to {biz}. We will come back to you shortly. If you need us sooner, call us{phone}.',
    'Thanks for your note - we have it and the {biz} team will reply soon. If it is time-sensitive, please call us{phone}.',
    'Thanks for emailing {biz}! Your message is with us and we will get back to you shortly. For urgent matters, call us{phone}.',
    'Thank you for getting in touch with {biz}. We will reply as soon as we can - or call us{phone} if it is urgent.',
    'Thanks for your message! We will get back to you shortly on behalf of {biz}. If it is urgent, feel free to call us{phone}.'
  ]
};

function templateEmailReply(email, settings, variant) {
  const category = classifyEmail(email);
  const tone = TONES.has(settings.tone) ? settings.tone : 'friendly';
  const v = Math.abs(Math.floor(Number(variant) || 0));
  const b = v % 10;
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
  const hi = greetings[v % greetings.length];
  const body = EMAIL_BODIES[category][b].replace(/\{biz\}/g, biz).replace(/\{phone\}/g, phonePart);
  return joinSignature(hi + '\n\n' + body, settings);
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
      return { draft, source: 'ai', note: 'Drafted with ' + aiModelLabel(settings), category };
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
