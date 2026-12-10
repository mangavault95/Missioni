// Calendari esterni (es. calendario iCloud condiviso, pubblicato come link webcal://)
// e feed .ics degli appuntamenti dell'app, da aggiungere al Calendario di iPhone.
const IcalExpander = require('ical-expander');

const pad = n => String(n).padStart(2, '0');
const dateStr = t => `${t.year}-${pad(t.month)}-${pad(t.day)}`;

async function fetchCalendar(cal) {
  const url = cal.url.trim().replace(/^webcals?:\/\//i, 'https://');
  const r = await fetch(url, { headers: { 'User-Agent': 'Missioni/1.0', Accept: 'text/calendar' }, redirect: 'follow' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const ics = await r.text();
  if (!ics.includes('BEGIN:VCALENDAR')) throw new Error('il link non è un calendario');
  const exp = new IcalExpander({ ics, maxIterations: 2000, skipInvalidDates: true });
  const from = new Date(Date.now() - 60 * 86400000), to = new Date(Date.now() + 400 * 86400000);
  const { events, occurrences } = exp.between(from, to);
  const out = [];
  const add = (ev, start, end, idSuffix) => {
    const allDay = start.isDate;
    out.push({
      id: `${cal.id}:${ev.uid}:${idSuffix}`,
      cal: cal.id,
      title: ev.summary || '(senza titolo)',
      location: ev.location || '',
      notes: (ev.description || '').slice(0, 400),
      allDay,
      // per gli eventi di tutto il giorno si passa la data, il client la colloca nel suo fuso
      date: allDay ? dateStr(start) : null,
      endDate: allDay && end ? dateStr(end) : null,
      start: allDay ? null : start.toJSDate().getTime(),
      end: allDay || !end ? null : end.toJSDate().getTime(),
    });
  };
  for (const ev of events) add(ev, ev.startDate, ev.endDate, ev.startDate.toString());
  for (const o of occurrences) add(o.item, o.startDate, o.endDate, o.startDate.toString());
  return out;
}

// --- export .ics ---
const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utc = ts => new Date(ts).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const ymd = ts => { const d = new Date(ts); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
function fold(line) {
  const out = [];
  while (line.length > 74) { out.push(line.slice(0, 74)); line = ' ' + line.slice(74); }
  out.push(line);
  return out.join('\r\n');
}
function buildIcs(db, userId) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Missioni//IT', 'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${icsEsc('Missioni · ' + db.settings.household)}`, 'X-WR-TIMEZONE:Europe/Rome', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M', 'X-PUBLISHED-TTL:PT15M'];
  const name = id => (db.users.find(u => u.id === id) || {}).name || '';
  for (const e of db.events) {
    lines.push('BEGIN:VEVENT', `UID:${e.id}@missioni`, `DTSTAMP:${utc(Date.now())}`);
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${ymd(e.start)}`, `DTEND;VALUE=DATE:${ymd(e.start + 86400000)}`);
    else lines.push(`DTSTART:${utc(e.start)}`, `DTEND:${utc(e.end || e.start + 3600000)}`);
    lines.push(`SUMMARY:${icsEsc(e.title + (e.who !== 'entrambi' ? ` (${name(e.who)})` : ''))}`);
    if (e.place) lines.push(`LOCATION:${icsEsc(e.place.label)}`, `GEO:${e.place.lat};${e.place.lng}`);
    if (e.notes) lines.push(`DESCRIPTION:${icsEsc(e.notes)}`);
    if (e.remind) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(e.title)}`, `TRIGGER:-PT${e.remind}M`, 'END:VALARM');
    lines.push('END:VEVENT');
  }
  // le missioni con scadenza assegnate a me
  for (const m of db.missions) {
    if (m.status !== 'attiva' || !m.due || m.assignee !== userId) continue;
    lines.push('BEGIN:VEVENT', `UID:m-${m.id}@missioni`, `DTSTAMP:${utc(Date.now())}`, `DTSTART:${utc(m.due)}`, `DTEND:${utc(m.due + 1800000)}`,
      `SUMMARY:${icsEsc('🎯 ' + m.title)}`, `DESCRIPTION:${icsEsc((m.objectives[0] && m.objectives[0].text) || m.details || '')}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { fetchCalendar, buildIcs };
