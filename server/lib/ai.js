'use strict';
/* Multi-provider AI client (zero dependencies): Google Gemini, OpenAI, Anthropic Claude,
 * Groq, OpenRouter, DeepSeek, Mistral and any OpenAI-compatible custom endpoint.
 * A key is only used if the business saved one in Settings (or REVIEW_AI_KEY env). */
const netLib = require('./net.js');

const PROVIDERS = {
  gemini: { label: 'Google Gemini', kind: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-3.1-flash-lite' },
  openai: { label: 'OpenAI', kind: 'openai', base: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  anthropic: { label: 'Anthropic Claude', kind: 'anthropic', base: 'https://api.anthropic.com/v1', defaultModel: 'claude-3-5-haiku-latest' },
  groq: { label: 'Groq', kind: 'openai', base: 'https://api.groq.com/openai/v1', defaultModel: 'llama-3.3-70b-versatile' },
  openrouter: { label: 'OpenRouter', kind: 'openai', base: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o-mini' },
  deepseek: { label: 'DeepSeek', kind: 'openai', base: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  mistral: { label: 'Mistral', kind: 'openai', base: 'https://api.mistral.ai/v1', defaultModel: 'mistral-small-latest' },
  custom: { label: 'Custom (OpenAI-compatible)', kind: 'openai', base: '', defaultModel: '' }
};
const PROVIDER_IDS = Object.keys(PROVIDERS);

function cleanText(raw) {
  let t = String(raw || '').trim();
  t = t.replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, '').trim();
  t = t.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return t;
}

function providerOf(settings) {
  const id = PROVIDERS[settings && settings.aiProvider] ? settings.aiProvider : 'gemini';
  return Object.assign({ id }, PROVIDERS[id]);
}

function providerLabel(settings) {
  return providerOf(settings).label;
}

function baseUrlFor(settings) {
  const p = providerOf(settings);
  if (process.env.AI_API_BASE) return String(process.env.AI_API_BASE).replace(/\/+$/, '');
  if (p.kind === 'openai' && p.id === 'custom') {
    const b = String((settings && settings.aiBaseUrl) || '').trim();
    if (!b) throw Object.assign(new Error('Add the custom AI base URL in Settings -> Advanced.'), { status: 0 });
    return b.replace(/\/+$/, '');
  }
  return p.base;
}

async function generate(prompt, settings, opts) {
  const fetchImpl = (opts && opts.fetchImpl) || globalThis.fetch;
  const key = String((settings && settings.aiKey) || '').trim();
  if (!key) throw Object.assign(new Error('No AI key saved'), { status: 0, noKey: true });
  const p = providerOf(settings);
  const model = String((settings && settings.model) || '').trim() || p.defaultModel;
  const base = baseUrlFor(settings);
  const customBase = !process.env.AI_API_BASE && p.id === 'custom';
  if (customBase) await netLib.assertPublicHttpUrl(base); // block private/internal endpoints (SSRF guard)
  const temperature = opts && opts.temperature !== undefined ? opts.temperature : 0.7;
  const maxTokens = (opts && opts.maxOutputTokens) || 400;
  const signal = AbortSignal.timeout(opts && opts.timeoutMs ? opts.timeoutMs : 25000);
  let url; let headers; let body;
  if (p.kind === 'gemini') {
    url = base + '/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
    headers = { 'content-type': 'application/json' };
    body = { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature, maxOutputTokens: maxTokens } };
  } else if (p.kind === 'anthropic') {
    url = base + '/messages';
    headers = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
    body = { model, max_tokens: Math.max(maxTokens, 400), temperature, messages: [{ role: 'user', content: prompt }] };
  } else {
    url = base + '/chat/completions';
    headers = { 'content-type': 'application/json', authorization: 'Bearer ' + key };
    body = { model, temperature, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] };
  }
  const res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: customBase ? 'error' : 'follow' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || json.error.status)) || (json && json.message) || ('HTTP ' + res.status);
    throw Object.assign(new Error(String(msg).slice(0, 180)), { status: res.status });
  }
  let raw = '';
  if (p.kind === 'gemini') {
    const parts = json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
    raw = Array.isArray(parts) ? parts.map((x) => x.text || '').join('') : '';
  } else if (p.kind === 'anthropic') {
    raw = json && Array.isArray(json.content) ? json.content.map((x) => (x && x.text) || '').join('') : '';
  } else {
    raw = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    if (Array.isArray(raw)) raw = raw.map((x) => (x && x.text) || '').join('');
  }
  const out = cleanText(raw || '');
  if (!out) throw Object.assign(new Error('AI returned an empty reply'), { status: 0 });
  return out;
}

module.exports = { PROVIDERS, PROVIDER_IDS, providerOf, providerLabel, baseUrlFor, generate, cleanText };
