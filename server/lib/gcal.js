'use strict';
/* Google Calendar API v3 helper (events list/insert/update/delete) - zero dependencies.
 * Reuses the Gmail OAuth client credentials + token endpoint from gmail.js. */
const gmailLib = require('./gmail');

const SCOPES = ['https://www.googleapis.com/auth/calendar.events'];

function apiBase() {
  return String(process.env.GCAL_API_BASE || 'https://www.googleapis.com/calendar/v3').replace(/\/+$/, '');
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

async function apiRequest(accessToken, pathname, opts, fetchImpl) {
  const f = fetchImpl || fetch;
  const o = opts || {};
  const res = await f(apiBase() + pathname, {
    method: o.method || 'GET',
    headers: Object.assign({ authorization: 'Bearer ' + accessToken }, o.body ? { 'content-type': 'application/json' } : {}),
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  if (!res.ok) {
    const msg = (json && json.error && (json.error.message || json.error.status)) || ('Calendar API error (HTTP ' + res.status + ')');
    throw Object.assign(new Error(String(msg).slice(0, 200)), { status: res.status });
  }
  return json || {};
}

async function listEvents(accessToken, calendarId, timeMinIso, timeMaxIso, fetchImpl) {
  const cal = encodeURIComponent(calendarId || 'primary');
  const qs = 'singleEvents=true&orderBy=startTime&maxResults=250&timeMin=' + encodeURIComponent(timeMinIso) + '&timeMax=' + encodeURIComponent(timeMaxIso);
  const data = await apiRequest(accessToken, '/calendars/' + cal + '/events?' + qs, {}, fetchImpl);
  return Array.isArray(data.items) ? data.items : [];
}

async function insertEvent(accessToken, calendarId, event, fetchImpl) {
  const cal = encodeURIComponent(calendarId || 'primary');
  return apiRequest(accessToken, '/calendars/' + cal + '/events', { method: 'POST', body: event }, fetchImpl);
}

async function updateEvent(accessToken, calendarId, eventId, event, fetchImpl) {
  const cal = encodeURIComponent(calendarId || 'primary');
  return apiRequest(accessToken, '/calendars/' + cal + '/events/' + encodeURIComponent(eventId), { method: 'PATCH', body: event }, fetchImpl);
}

async function deleteEvent(accessToken, calendarId, eventId, fetchImpl) {
  const cal = encodeURIComponent(calendarId || 'primary');
  try {
    await apiRequest(accessToken, '/calendars/' + cal + '/events/' + encodeURIComponent(eventId), { method: 'DELETE' }, fetchImpl);
    return true;
  } catch (err) {
    if (err && (err.status === 404 || err.status === 410)) return true;
    throw err;
  }
}

function toGoogleEvent(lead, settings) {
  const b = lead.booking || {};
  const s = settings || {};
  return {
    summary: ((b.service ? b.service + ' - ' : '') + (lead.name || 'Appointment')),
    description: 'Booked via LilanHQ\nCustomer: ' + (lead.name || '') + '\nContact: ' + (lead.contact || '') + (b.service ? '\nService: ' + b.service : ''),
    location: s.address || '',
    start: { dateTime: new Date(b.start).toISOString() },
    end: { dateTime: new Date(b.end).toISOString() }
  };
}

function fromGoogleEvent(ev) {
  const st = (ev && ev.start) || {};
  const en = (ev && ev.end) || {};
  const allDay = !st.dateTime;
  const start = allDay ? Date.parse(st.date + 'T00:00:00') : Date.parse(st.dateTime);
  const end = allDay ? Date.parse((en.date || st.date) + 'T00:00:00') : Date.parse(en.dateTime);
  return {
    id: String(ev.id || ''),
    title: String(ev.summary || '(no title)'),
    start: Number.isFinite(start) ? start : Date.now(),
    end: Number.isFinite(end) ? end : (Number.isFinite(start) ? start + 3600000 : Date.now() + 3600000),
    allDay,
    location: String(ev.location || ''),
    htmlLink: String(ev.htmlLink || '')
  };
}

module.exports = { SCOPES, apiBase, buildAuthUrl, listEvents, insertEvent, updateEvent, deleteEvent, toGoogleEvent, fromGoogleEvent };
