// Calendari esterni (es. calendario iCloud condiviso, pubblicato come link webcal://)
// e feed .ics degli appuntamenti dell'app, da aggiungere al Calendario di iPhone.
const IcalExpander = require('ical-expander');

const pad = n => String(n).padStart(2, '0');
const dateStr = t => `${t.year}-${pad(t.month)}-${pad(t.day)}`;

const dns = require('dns').promises;
const net = require('net');
// niente indirizzi interni (127.x, 10.x, 192.168.x, metadati cloud 169.254.x…): il server
// non deve diventare un modo per sondare la rete privata
function privateIp(ip) {
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return privateIp(l.slice(7));
    return l === '::' || l === '::1' || /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || l.startsWith('ff');
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
}
async function safeGet(url, max = 5 * 1024 * 1024) {
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new Error('serve un link https:// o webcal://');
    if (u.username || u.password) throw new Error('link non valido');
    const addrs = await dns.lookup(u.hostname, { all: true }).catch(() => []);
    if (!addrs.length) throw new Error('indirizzo sconosciuto');
    if (addrs.some(a => privateIp(a.address))) throw new Error('indirizzo non consentito');
    const r = await fetch(u, { headers: { 'User-Agent': 'Missioni/1.0', Accept: 'text/calendar' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if ([301, 302, 303, 307, 308].includes(r.status)) { url = new URL(r.headers.get('location') || '', u).href; continue; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (Number(r.headers.get('content-length')) > max) throw new Error('calendario troppo grande');
    const reader = r.body.getReader(), parts = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.length; if (size > max) { reader.cancel().catch(() => {}); throw new Error('calendario troppo grande'); }
      parts.push(value);
    }
    return Buffer.concat(parts).toString('utf8');
  }
  throw new Error('troppi reindirizzamenti');
}

async function fetchCalendar(cal) {
  const url = cal.url.trim().replace(/^webcals?:\/\//i, 'https://');
  const ics = await safeGet(url);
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
