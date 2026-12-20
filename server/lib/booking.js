'use strict';
/* Booking slots, .ics files and Google Calendar links. */

function parseHHMM(s, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
  if (!m) return fallback;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return fallback;
  return h * 60 + mi;
}

function settingsOf(settings) {
  const s = settings || {};
  const start = parseHHMM(s.bookingStart, 9 * 60);
  let end = parseHHMM(s.bookingEnd, 17 * 60);
  if (end <= start) end = start; // invalid windows are rejected on save; no silent extension
  const slotMinutes = [15, 30, 45, 60, 90, 120].indexOf(Number(s.bookingSlotMinutes)) !== -1 ? Number(s.bookingSlotMinutes) : 60;
  const leadHours = Math.max(0, Math.min(168, Number(s.bookingLeadHours) || 0));
  let days = String(s.bookingDays || '1,2,3,4,5').split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  days = Array.from(new Set(days)).sort();
  if (!days.length) days = [1, 2, 3, 4, 5];
  return { start, end, slotMinutes, leadHours, days };
}

function dayKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

function fmtTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

function generateSlots(settings, bookedStarts, now, daysAhead) {
  const cfg = settingsOf(settings);
  const out = [];
  const horizon = daysAhead || 14;
  const taken = new Set((bookedStarts || []).map((t) => Math.floor(Number(t) / 60000)));
  const nowMs = now || Date.now();
  const minStart = nowMs + cfg.leadHours * 3600000;
  const base = new Date(nowMs);
  base.setHours(0, 0, 0, 0);
  for (let i = 0; i < horizon; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    if (cfg.days.indexOf(d.getDay()) === -1) continue;
    const slots = [];
    for (let m = cfg.start; m + cfg.slotMinutes <= cfg.end; m += cfg.slotMinutes) {
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(m / 60), m % 60, 0, 0).getTime();
      if (start < minStart) continue;
      if (taken.has(Math.floor(start / 60000))) continue;
      slots.push({ start, label: fmtTime(m) });
    }
    if (slots.length) out.push({ date: dayKey(d), label: d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }), slots });
  }
  return out;
}

function isSlotAllowed(settings, startMs, bookedStarts, now) {
  if (!Number.isFinite(Number(startMs))) return false;
  const slots = generateSlots(settings, bookedStarts, now, 30);
  for (const day of slots) {
    for (const s of day.slots) if (s.start === Number(startMs)) return true;
  }
  return false;
}

function icsFor(booking, settings) {
  const start = new Date(booking.start);
  const end = new Date(booking.end);
  const fmt = (d) => d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0') + 'T' + String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + '00Z';
  const esc = (t) => String(t || '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').replace(/\r/g, ' ').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  const fold = (line) => {
    if (Buffer.byteLength(line, 'utf8') <= 75) return line;
    const parts = [];
    let cur = '';
    let curBytes = 0;
    let limit = 75;
    for (const ch of line) {
      const b = Buffer.byteLength(ch, 'utf8');
      if (curBytes + b > limit && cur) { parts.push(cur); cur = ' ' + ch; curBytes = 1 + b; limit = 75; }
      else { cur += ch; curBytes += b; }
    }
    if (cur) parts.push(cur);
    return parts.join('\r\n');
  };
  const biz = (settings && settings.businessName) || 'Appointment';
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LilanHQ//Booking//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', 'UID:' + (booking.uid || ('booking-' + booking.start)) + '@lilanhq', 'DTSTAMP:' + fmt(new Date()),
    'DTSTART:' + fmt(start), 'DTEND:' + fmt(end),
    'SUMMARY:' + esc((booking.service ? booking.service + ' - ' : '') + biz),
    'DESCRIPTION:' + esc(booking.description || ('Booked with ' + biz)),
    'LOCATION:' + esc((settings && settings.address) || ''),
    'END:VEVENT', 'END:VCALENDAR'
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

function googleCalendarUrl(booking, settings) {
  const start = new Date(booking.start);
  const end = new Date(booking.end);
  const fmt = (d) => d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0') + 'T' + String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + '00Z';
  const biz = (settings && settings.businessName) || 'Appointment';
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: (booking.service ? booking.service + ' - ' : '') + biz,
    dates: fmt(start) + '/' + fmt(end),
    details: 'Booked with ' + biz,
    location: (settings && settings.address) || ''
  });
  return 'https://calendar.google.com/calendar/render?' + params.toString();
}

module.exports = { parseHHMM, settingsOf, dayKey, fmtTime, generateSlots, isSlotAllowed, icsFor, googleCalendarUrl };
