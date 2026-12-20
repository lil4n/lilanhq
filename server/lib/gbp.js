'use strict';
/* Google Business Profile (reviews) API helper - zero dependencies.
 * Reuses the Gmail OAuth client + token endpoint. Requires Google to approve
 * Business Profile API access for the Cloud project. */
const gmailLib = require('./gmail');

const SCOPES = ['https://www.googleapis.com/auth/business.manage'];

function reviewsBase() {
  return String(process.env.GBP_API_BASE || 'https://mybusiness.googleapis.com/v4').replace(/\/+$/, '');
}
function accountsBase() {
  return String(process.env.GBP_ACCOUNTS_BASE || 'https://mybusinessaccountmanagement.googleapis.com/v1').replace(/\/+$/, '');
}

function buildAuthUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  });
  return gmailLib.endpoints().auth + '?' + params.toString();
}

async function apiRequest(accessToken, url, opts, fetchImpl) {
  const f = fetchImpl || fetch;
  const o = opts || {};
  const res = await f(url, {
    method: o.method || 'GET',
    headers: Object.assign({ authorization: 'Bearer ' + accessToken }, o.body ? { 'content-type': 'application/json' } : {}),
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || json.error.status)) || ('Business Profile API error (HTTP ' + res.status + ')');
    throw Object.assign(new Error(String(msg).slice(0, 200)), { status: res.status });
  }
  return json || {};
}

async function listAccounts(accessToken, fetchImpl) {
  const data = await apiRequest(accessToken, accountsBase() + '/accounts', {}, fetchImpl);
  return Array.isArray(data.accounts) ? data.accounts : [];
}

function pathOf(name) {
  return String(name || '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}

async function listLocations(accessToken, accountName, fetchImpl) {
  const data = await apiRequest(accessToken, accountsBase() + '/' + pathOf(accountName) + '/locations?pageSize=20', {}, fetchImpl);
  return Array.isArray(data.locations) ? data.locations : [];
}

async function listReviews(accessToken, locationName, fetchImpl) {
  const data = await apiRequest(accessToken, reviewsBase() + '/' + pathOf(locationName) + '/reviews?pageSize=50', {}, fetchImpl);
  return Array.isArray(data.reviews) ? data.reviews : [];
}

async function updateReply(accessToken, reviewName, comment, fetchImpl) {
  return apiRequest(accessToken, reviewsBase() + '/' + pathOf(reviewName) + '/reply', { method: 'PUT', body: { comment } }, fetchImpl);
}

const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

function mapGoogleReview(rev) {
  const reviewer = rev && rev.reviewer ? rev.reviewer.displayName : '';
  return {
    googleReviewId: String((rev && rev.reviewId) || ''),
    author: String(reviewer || 'Google reviewer').slice(0, 60),
    rating: STARS[rev && rev.starRating] || 5,
    text: String((rev && rev.comment) || '').slice(0, 1500) || '(No review text)',
    createdAt: rev && rev.createTime ? (Date.parse(rev.createTime) || Date.now()) : Date.now(),
    replyText: rev && rev.reviewReply ? String(rev.reviewReply.comment || '') : ''
  };
}

module.exports = { SCOPES, reviewsBase, accountsBase, buildAuthUrl, listAccounts, listLocations, listReviews, updateReply, mapGoogleReview };
