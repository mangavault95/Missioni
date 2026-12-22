// Server "Missioni" — API REST + Server-Sent Events + Web Push
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const webpush = require('web-push');
const { createStore } = require('./store');
const { fetchCalendar, buildIcs } = require('./ical');

const PORT = process.env.PORT || 3000;
const store = createStore();
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
// intestazioni di sicurezza (CSP stretta: niente script esterni, niente iframe altrui)
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' https://tiles.openfreemap.org https://photon.komoot.io https://overpass-api.de",
  "img-src 'self' data: blob: https://tiles.openfreemap.org",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "frame-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
const jsonSmall = express.json({ limit: '1mb' }), jsonVault = express.json({ limit: '30mb' });
// l'archivio accetta corpi grandi, ma solo da chi è già autenticato (niente DoS da anonimi)
app.use((req, res, next) => req.path.startsWith('/api/vault/') ? auth(req, res, () => jsonVault(req, res, next)) : jsonSmall(req, res, next));

// ---------------------------------------------------------------- stato
let db = null;
const uid = () => crypto.randomBytes(8).toString('hex');
const now = () => Date.now();

function emptyDb() {
  return {
    version: 1,
    setup: false,
    pinHash: null,
    tokens: {},           // token -> userId
    vapid: null,
    pushSubs: {},         // userId -> [subscription]
    settings: {
      household: 'Famiglia',
      babyName: 'Bambina',
      currency: '$',
      radius: 150,        // metri per la notifica di prossimità
      home: null,         // {lat,lng,label}
    },
    users: [],            // {id,name,initial,color,balance,bio}
    missions: [],
    places: [],
    transactions: [],
    events: [],
    feeds: [],
    meds: [],
    medTypes: [],
    diapers: [],
    sleeps: [],           // pisolini {id,ts(inizio),end|null,by,endBy}
    rewards: [],
    locations: {},        // userId -> {lat,lng,ts}
    calendars: [],        // calendari esterni {id,url,name,color,lastSync,lastError,count}
  };
}

let saveTimer = null;
function persist() {
  db.version++;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.save(db).catch(e => console.error('save error', e)), 150);
  broadcast({ type: 'sync', version: db.version });
}

// PIN: scrypt con sale casuale (il vecchio formato sha256 viene aggiornato al primo accesso)
const legacyPin = pin => crypto.createHash('sha256').update('missioni:' + String(pin)).digest('hex');
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return 's2:' + salt + ':' + crypto.scryptSync(String(pin), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
}
function checkPin(pin) {
  const h = db.pinHash || '';
  if (typeof pin !== 'string' && typeof pin !== 'number') return false;
  if (String(pin).length > 64) return false;
  if (h.startsWith('s2:')) {
    const [, salt, hex] = h.split(':');
    const got = crypto.scryptSync(String(pin), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const ok = crypto.timingSafeEqual(got, Buffer.from(hex, 'hex'));
    if (ok && db.pinWeak !== String(pin).length < 6) { db.pinWeak = String(pin).length < 6; persist(); }
    return ok;
  }
  const ok = crypto.timingSafeEqual(Buffer.from(legacyPin(pin)), Buffer.from(h.padEnd(64, '0').slice(0, 64)));
  if (ok) { db.pinHash = hashPin(pin); persist(); }
  return ok;
}
// salvataggio senza avvisare i telefoni (contatori di sicurezza, ultimo uso dei token…)
let quietTimer = null;
function persistQuiet() {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => store.save(db).catch(e => console.error('save error', e)), 400);
}
// limitatore tentativi: per chiave (IP, utente o globale). È SALVATO nel database, quindi
// sopravvive ai riavvii (Render gratuito si spegne e riaccende spesso). Un contatore si azzera
// solo dopo 24 ore senza errori, non quando qualcun altro entra con il PIN giusto.
const sec = () => (db.sec = db.sec || { lim: {}, alerts: {} });
const DAY = 86400000;
function limRec(key) {
  const L = sec().lim, l = L[key];
  if (l && l.until < now() && now() - l.last > DAY) { delete L[key]; return null; }
  return l || null;
}
function limited(key) { const l = limRec(key); return l && l.until > now() ? Math.ceil((l.until - now()) / 1000) : 0; }
function fail(key, base = 30, cap = 24 * 3600) {
  const L = sec().lim;
  const l = limRec(key) || { n: 0, until: 0, last: 0 };
  l.n++; l.last = now();
  if (l.n >= 5) l.until = now() + Math.min(base * 2 ** (l.n - 5), cap) * 1000;
  L[key] = l;
  const keys = Object.keys(L);
  if (keys.length > 500) keys.sort((a, b) => L[a].last - L[b].last).slice(0, keys.length - 500).forEach(k => delete L[k]);
  persistQuiet();
  return l.n;
}
const succeed = key => { if (sec().lim[key]) { delete sec().lim[key]; persistQuiet(); } };
// avvisi di sicurezza a entrambi, al massimo uno all'ora per tipo
function secAlert(kind, body, force) {
  const A = sec().alerts;
  if (!force && A[kind] && now() - A[kind] < 3600000) return;
  A[kind] = now(); persistQuiet();
  for (const u of db.users) push(u.id, { kind: 'security', tag: 'sec-' + kind, title: 'SICUREZZA', body });
}
// indirizzo del client (Render passa quello vero in X-Forwarded-For)
const ipOf = req => String(req.ip || '').replace(/^::ffff:/, '');
function deviceOf(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'dispositivo';
  const br = /CriOS|Chrome\//.test(ua) && !/Edg/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Edg/.test(ua) ? 'Edge' : /Safari/.test(ua) ? 'Safari' : '';
  return br ? `${os} · ${br}` : os;
}
const waitMsg = s => s > 90 ? `${Math.ceil(s / 60)} minuti` : `${s} secondi`;
// token di sessione: nel database solo l'hash, scadono dopo 90 giorni di inattività
const tokHash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const TOKEN_IDLE = 90 * 86400000;
function newToken(userId, req) {
  const t = crypto.randomBytes(32).toString('hex');
  db.tokens[tokHash(t)] = { id: uid(), u: userId, c: now(), l: now(), ua: deviceOf(req?.headers['user-agent']), ip: req ? ipOf(req) : '' };
  return t;
}
function tokenUser(t, req) {
  if (!t || typeof t !== 'string') return null;
  const k = tokHash(t), v = db.tokens[k];
  if (!v) return null;
  if (now() - v.l > TOKEN_IDLE) { delete db.tokens[k]; persist(); return null; }
  if (now() - v.l > 3600000) { v.l = now(); if (req) v.ip = ipOf(req); persistQuiet(); }
  return v.u;
}
const bearer = req => (req.headers.authorization || '').replace(/^Bearer /, '');
// revoca token: chiude anche lo stream live di quel dispositivo
function dropToken(k) {
  delete db.tokens[k];
  for (const c of clients) if (c.th === k) { try { c.res.end(); } catch {} clients.delete(c); }
}

// ---------------------------------------------------------------- SSE
const clients = new Set(); // {res,userId}
function broadcast(msg, onlyUser) {
  const data = `data: ${JSON.stringify(msg)}\n\n`;
  for (const c of clients) if (!onlyUser || c.userId === onlyUser) c.res.write(data);
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000);

// ---------------------------------------------------------------- push
function initVapid() {
  if (!db.vapid) db.vapid = webpush.generateVAPIDKeys();
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:missioni@example.com',
    db.vapid.publicKey, db.vapid.privateKey
  );
}
async function push(userId, payload) {
  // evento live (banner in app) + notifica push (app chiusa)
  broadcast({ type: 'notify', ...payload }, userId);
  const subs = db.pushSubs[userId] || [];
  const alive = [];
  for (const s of subs) {
    try { await webpush.sendNotification(s, JSON.stringify(payload)); alive.push(s); }
    catch (e) { if (e.statusCode !== 404 && e.statusCode !== 410) alive.push(s); }
  }
  if (alive.length !== subs.length) { db.pushSubs[userId] = alive; persist(); }
}

// ---------------------------------------------------------------- helpers
const userById = id => db.users.find(u => u.id === id);
const other = id => db.users.find(u => u.id !== id);
const money = n => '$' + Math.round(n).toLocaleString('it-IT');

function auth(req, res, next) {
  if (req.userId) return next(); // già verificato (rotte dell'archivio)
  // solo intestazione Authorization: mai token negli URL (finirebbero nei log)
  const userId = tokenUser(bearer(req), req);
  if (!userId || !userById(userId)) return res.status(401).json({ error: 'non autorizzato' });
  req.userId = userId;
  req.user = userById(userId);
  next();
}

function shortcutKey(userId) {
  db.shortcutKeys = db.shortcutKeys || {};
  if (!db.shortcutKeys[userId]) { db.shortcutKeys[userId] = crypto.randomBytes(12).toString('hex'); persist(); }
  return db.shortcutKeys[userId];
}
const EPHEMERAL = !!process.env.RENDER && !process.env.DATABASE_URL;

function publicState(userId) {
  const { pinHash, tokens, vapid, pushSubs, shortcutKeys, vault, sec: _sec, pinWeak, ...rest } = db;
  return { ...rest, pinWeak: !!pinWeak, vaultSetup: !!vault?.setup, extEvents: Object.values(extEvents).flat(), me: userId, pushKey: db.vapid.publicKey, hasPush: (pushSubs[userId] || []).length > 0, shortcutKey: shortcutKey(userId), ephemeral: EPHEMERAL };
}

function tx(userId, amount, label, ref) {
  const u = userById(userId);
  u.balance = Math.round((u.balance || 0) + amount);
  db.transactions.unshift({ id: uid(), userId, amount, label, ref, ts: now() });
  db.transactions = db.transactions.slice(0, 500);
}

const COLOR = /^#[0-9a-fA-F]{3,8}$/;
const clampStr = (s, n = 200) => (s == null ? '' : String(s)).slice(0, n);
function cleanPlace(p) {
  if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return null;
  return { lat: p.lat, lng: p.lng, label: clampStr(p.label, 120) };
}
function cleanObjectives(list) {
  return (Array.isArray(list) ? list : []).slice(0, 10)
    .map(o => ({ id: o.id || uid(), text: clampStr(o.text, 160), place: cleanPlace(o.place), done: !!o.done, doneAt: o.doneAt || null }))
    .filter(o => o.text || o.place);
}

// ---------------------------------------------------------------- setup / login
app.get('/api/status', (req, res) => {
  res.json({
    setup: db.setup,
    household: db.settings.household,
    storage: store.kind === 'postgres' ? 'database' : 'file',
    ephemeral: EPHEMERAL,
    users: db.users.map(u => ({ id: u.id, name: u.name, initial: u.initial, color: u.color })),
  });
});

app.post('/api/setup', (req, res) => {
  if (db.setup) return res.status(400).json({ error: 'già configurato' });
  const { pin, players, household, babyName } = req.body || {};
  if (!/^\d{6,12}$/.test(String(pin || ''))) return res.status(400).json({ error: 'PIN di 6-12 cifre' });
  if (!Array.isArray(players) || players.length !== 2 || players.some(p => !p.name)) return res.status(400).json({ error: 'servono due giocatori' });
  const colors = ['#f27ebd', '#f27ebd'];
  db.users = players.map((p, i) => ({
    id: uid(), name: clampStr(p.name, 24), initial: clampStr(p.name, 1).toUpperCase(),
    color: colors[i], balance: 0, pronoun: p.pronoun === 'lei' ? 'lei' : 'lui',
  }));
  db.pinHash = hashPin(pin);
  if (household) db.settings.household = clampStr(household, 40);
  if (babyName) db.settings.babyName = clampStr(babyName, 30);
  db.medTypes = [
    { id: uid(), name: 'Tachipirina', dose: '', unit: 'ml', intervalH: 6 },
    { id: uid(), name: 'Vitamina D', dose: '', unit: 'gocce', intervalH: 24 },
  ];
  db.rewards = [
    { id: uid(), title: 'Massaggio di 20 minuti', price: 5000, by: null },
    { id: uid(), title: 'Scelgo io il film', price: 1500, by: null },
    { id: uid(), title: 'Colazione a letto', price: 4000, by: null },
    { id: uid(), title: 'Pomeriggio libero', price: 12000, by: null },
  ];
  db.setup = true;
  persist();
  res.json({ ok: true });
});

app.post('/api/login', (req, res) => {
  const { pin, userId } = req.body || {};
  if (!db.setup) return res.status(400).json({ error: 'non configurato' });
  if (!userById(userId)) return res.status(400).json({ error: 'giocatore sconosciuto' });
  const ip = ipOf(req);
  const wait = limited('ip:' + ip) || limited('login');
  if (wait) return res.status(429).json({ error: `Troppi tentativi. Riprova tra ${waitMsg(wait)}.` });
  if (!checkPin(pin)) {
    fail('ip:' + ip);
    // contatore globale: non si azzera con un accesso riuscito, solo dopo 24 ore senza errori
    const g = fail('login', 60, 30 * 60);
    if (g >= 3) secAlert('login', `${g} tentativi di accesso con PIN errato nelle ultime ore (ultimo da ${ip}). Se non siete stati voi, cambiate subito il PIN in Profilo › Sicurezza.`, g === 3);
    return res.status(401).json({ error: 'PIN errato' });
  }
  succeed('ip:' + ip);
  const token = newToken(userId, req);
  persist();
  const u = userById(userId);
  for (const x of db.users) push(x.id, { kind: 'security', tag: 'sec-newlogin', title: 'NUOVO ACCESSO', body: `${u.name} è entrato da ${deviceOf(req.headers['user-agent'])} (${ip}). Se non siete stati voi: Profilo › Sicurezza › Dispositivi.` });
  res.json({ token });
});

app.post('/api/logout', auth, (req, res) => {
  dropToken(tokHash(bearer(req)));
  persist();
  res.json({ ok: true });
});
// dispositivi connessi (di entrambi): si può scollegare qualsiasi sessione
app.get('/api/sessions', auth, (req, res) => {
  const mine = tokHash(bearer(req));
  res.json(Object.entries(db.tokens).map(([k, v]) => ({ id: v.id, u: v.u, c: v.c, l: v.l, ua: v.ua || 'dispositivo', ip: v.ip || '', current: k === mine }))
    .sort((a, b) => b.l - a.l));
});
app.delete('/api/sessions/:id', auth, (req, res) => {
  const e = Object.entries(db.tokens).find(([, v]) => v.id === req.params.id);
  if (!e) return res.status(404).json({ error: 'Sessione non trovata' });
  const [k, v] = e;
  dropToken(k);
  persist();
  if (v.u !== req.userId) push(v.u, { kind: 'security', tag: 'sec-revoke', title: 'SICUREZZA', body: `${req.user.name} ha scollegato un tuo dispositivo (${v.ua || 'dispositivo'}).` });
  res.json({ ok: true });
});
// esci da tutti gli altri dispositivi
app.post('/api/logout-others', auth, (req, res) => {
  const k = tokHash(bearer(req));
  let n = 0;
  for (const key of Object.keys(db.tokens)) if (key !== k) { dropToken(key); n++; }
  persist();
  res.json({ ok: true, n });
});
// cambio PIN (serve quello attuale)
app.post('/api/pin', auth, (req, res) => {
  const { oldPin, newPin } = req.body || {};
  const wait = limited('pin:' + req.userId);
  if (wait) return res.status(429).json({ error: `Troppi tentativi. Riprova tra ${waitMsg(wait)}.` });
  if (!checkPin(oldPin)) { fail('pin:' + req.userId); return res.status(401).json({ error: 'PIN attuale errato' }); }
  if (!/^\d{6,12}$/.test(String(newPin || ''))) return res.status(400).json({ error: 'Il nuovo PIN deve avere da 6 a 12 cifre' });
  succeed('pin:' + req.userId);
  db.pinHash = hashPin(newPin); db.pinWeak = false;
  const k = tokHash(bearer(req));
  for (const key of Object.keys(db.tokens)) if (key !== k) dropToken(key);
  persist();
  push(other(req.userId).id, { kind: 'security', tag: 'sec-pin', title: 'SICUREZZA', body: `${req.user.name} ha cambiato il PIN di casa. Accedi di nuovo con quello nuovo.` });
  res.json({ ok: true });
});

app.get('/api/state', auth, (req, res) => res.json(publicState(req.userId)));

// lo stream live (EventSource) non può mandare intestazioni: si usa un biglietto monouso da 60 secondi
const tickets = new Map(); // ticket -> {u, th, exp}
setInterval(() => { for (const [k, t] of tickets) if (t.exp < now()) tickets.delete(k); }, 60000).unref();
app.post('/api/stream-ticket', auth, (req, res) => {
  if (tickets.size > 200) tickets.clear();
  const t = crypto.randomBytes(24).toString('hex');
  tickets.set(t, { u: req.userId, th: tokHash(bearer(req)), exp: now() + 60000 });
  res.json({ ticket: t });
});
app.get('/api/stream', (req, res) => {
  const tk = tickets.get(String(req.query.t || ''));
  tickets.delete(String(req.query.t || ''));
  if (!tk || tk.exp < now() || !db.tokens[tk.th] || !userById(tk.u)) return res.status(401).json({ error: 'non autorizzato' });
  req.userId = tk.u;
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ type: 'hello', version: db.version })}\n\n`);
  const c = { res, userId: req.userId, th: tk.th };
  clients.add(c);
  req.on('close', () => clients.delete(c));
});

// ---------------------------------------------------------------- impostazioni / profilo
app.patch('/api/settings', auth, (req, res) => {
  const b = req.body || {};
  const s = db.settings;
  if (b.household != null) s.household = clampStr(b.household, 40);
  if (b.babyName != null) s.babyName = clampStr(b.babyName, 30);
  if (b.radius != null) s.radius = Math.max(30, Math.min(2000, Number(b.radius) || 150));
  if (b.home !== undefined) s.home = cleanPlace(b.home);
  persist();
  res.json({ ok: true });
});

app.patch('/api/users/:id', auth, (req, res) => {
  const u = userById(req.params.id);
  if (!u) return res.status(404).end();
  const b = req.body || {};
  if (b.name) { u.name = clampStr(b.name, 24); u.initial = u.name[0].toUpperCase(); }
  if (b.color && COLOR.test(b.color)) u.color = b.color;
  if (b.pronoun) u.pronoun = b.pronoun === 'lei' ? 'lei' : 'lui';
  persist();
  res.json({ ok: true });
});

app.post('/api/location', auth, (req, res) => {
  const { lat, lng, off } = req.body || {};
  if (off) delete db.locations[req.userId];
  else if (typeof lat === 'number' && typeof lng === 'number') db.locations[req.userId] = { lat, lng, ts: now() };
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- push
app.post('/api/push/subscribe', auth, (req, res) => {
  // solo i servizi push veri (Apple, Google, Mozilla, Microsoft): il server non deve chiamare indirizzi arbitrari
  const b = req.body || {}, k = b.keys || {};
  let host = '';
  try { const u = new URL(String(b.endpoint || '')); if (u.protocol === 'https:') host = u.hostname; } catch {}
  if (!/(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(host)
    || typeof k.p256dh !== 'string' || typeof k.auth !== 'string' || k.p256dh.length > 200 || k.auth.length > 100 || String(b.endpoint).length > 1000)
    return res.status(400).json({ error: 'Iscrizione push non valida' });
  const sub = { endpoint: String(b.endpoint), expirationTime: null, keys: { p256dh: k.p256dh, auth: k.auth } };
  const list = (db.pushSubs[req.userId] || []).filter(s => s.endpoint !== sub.endpoint);
  list.push(sub);
  db.pushSubs[req.userId] = list.slice(-5);
  persist();
  res.json({ ok: true });
});
app.post('/api/push/test', auth, async (req, res) => {
  await push(req.userId, { kind: 'test', title: 'CONNESSIONE STABILITA', body: 'Le notifiche funzionano.', tag: 'test' });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Comandi iPhone: "quando arrivo a…"
app.post('/api/shortcut/rotate', auth, (req, res) => {
  db.shortcutKeys[req.userId] = crypto.randomBytes(12).toString('hex');
  persist();
  res.json({ key: db.shortcutKeys[req.userId] });
});
function haversine(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const keyUser = k => Object.keys(db.shortcutKeys || {}).find(u => typeof k === 'string' && k.length === db.shortcutKeys[u].length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(db.shortcutKeys[u])));
app.all('/api/arrive', async (req, res) => {
  const q = { ...req.query, ...(req.body || {}) };
  const userId = keyUser(q.k);
  if (!userId || !userById(userId)) return res.status(401).type('text').send('Chiave non valida');
  let point = null;
  if (q.place === 'home') point = db.settings.home;
  else if (q.place) point = db.places.find(p => p.id === q.place) || null;
  if (!point && q.lat && q.lng) point = { lat: Number(q.lat), lng: Number(q.lng) };
  if (!point) return res.status(400).type('text').send('Luogo sconosciuto');
  const R = Math.max(250, db.settings.radius || 150);
  const hits = [];
  for (const m of db.missions) {
    if (m.status !== 'attiva' || m.assignee !== userId) continue;
    const o = m.objectives.find(o => o.place && !o.done && haversine(point, o.place) <= R);
    if (o) hits.push({ m, o });
  }
  for (const { m, o } of hits.slice(0, 3)) {
    push(userId, {
      kind: 'near', missionId: m.id, tag: 'near-' + m.id,
      title: 'SEI VICINO · ' + m.title.toUpperCase(),
      body: (o.text || m.title) + ' — ' + (o.place.label || '') + (m.reward ? ` · ${money(m.reward)}` : ''),
    });
  }
  res.type('text').send(hits.length ? hits.map(h => h.m.title).join(', ') : 'Nessuna missione qui');
});
app.get('/api/ping', (req, res) => res.type('text').send('ok'));

// ---------------------------------------------------------------- missioni
app.post('/api/missions', auth, async (req, res) => {
  const b = req.body || {};
  const assignee = userById(b.assignee) ? b.assignee : other(req.userId).id;
  const m = {
    id: uid(),
    subtitle: clampStr(b.subtitle, 60),
    title: clampStr(b.title, 60) || 'Nuova missione',
    details: clampStr(b.details, 500),
    type: clampStr(b.type, 20) || 'cuore',
    reward: Math.max(0, Math.min(1000000, Math.round(Number(b.reward) || 0))),
    hearts: Math.max(0, Math.min(3, Number(b.hearts) || 0)),
    urgency: ['normale', 'urgente', 'pericolo'].includes(b.urgency) ? b.urgency : 'normale',
    due: b.due || null,
    objectives: cleanObjectives(b.objectives),
    createdBy: req.userId,
    assignee,
    status: 'attiva',
    seen: assignee === req.userId,
    createdAt: now(),
    completedAt: null,
  };
  db.missions.unshift(m);
  persist();
  res.json(m);
  if (assignee !== req.userId) {
    push(assignee, {
      kind: 'mission', missionId: m.id, tag: 'mission-' + m.id,
      title: 'NUOVA MISSIONE · ' + m.title.toUpperCase(),
      body: `${req.user.name}: ${m.objectives[0]?.text || m.details || m.subtitle}` + (m.reward ? ` · ricompensa ${money(m.reward)}` : ''),
    });
  }
});

function findMission(req, res) {
  const m = db.missions.find(x => x.id === req.params.id);
  if (!m) { res.status(404).json({ error: 'missione non trovata' }); return null; }
  return m;
}

app.patch('/api/missions/:id', auth, (req, res) => {
  const m = findMission(req, res); if (!m) return;
  if (m.createdBy !== req.userId) return res.status(403).json({ error: 'solo chi ha creato la missione può modificarla' });
  const b = req.body || {};
  for (const k of ['subtitle', 'title', 'details', 'type']) if (b[k] != null) m[k] = clampStr(b[k], k === 'details' ? 500 : 60);
  if (b.reward != null && m.status === 'attiva') m.reward = Math.max(0, Math.round(Number(b.reward) || 0));
  if (b.hearts != null) m.hearts = Math.max(0, Math.min(3, Number(b.hearts) || 0));
  if (b.urgency) m.urgency = b.urgency;
  if (b.due !== undefined) m.due = b.due;
  if (b.objectives) m.objectives = cleanObjectives(b.objectives);
  if (b.assignee && userById(b.assignee)) m.assignee = b.assignee;
  persist();
  res.json(m);
});

app.post('/api/missions/:id/seen', auth, (req, res) => {
  const m = findMission(req, res); if (!m) return;
  if (m.assignee === req.userId && !m.seen) { m.seen = true; persist(); }
  res.json({ ok: true });
});

app.post('/api/missions/:id/objectives/:oid', auth, (req, res) => {
  const m = findMission(req, res); if (!m) return;
  const o = m.objectives.find(x => x.id === req.params.oid);
  if (!o) return res.status(404).end();
  o.done = !o.done; o.doneAt = o.done ? now() : null;
  persist();
  res.json(m);
});

app.post('/api/missions/:id/complete', auth, async (req, res) => {
  const m = findMission(req, res); if (!m) return;
  if (m.status !== 'attiva') return res.status(400).json({ error: 'missione non attiva' });
  if (m.assignee !== req.userId) return res.status(403).json({ error: 'non è la tua missione' });
  m.status = 'completata'; m.completedAt = now();
  m.objectives.forEach(o => { if (!o.done) { o.done = true; o.doneAt = now(); } });
  if (m.reward && m.createdBy !== m.assignee) tx(m.assignee, m.reward, 'Missione: ' + m.title, m.id);
  persist();
  res.json(m);
  if (m.createdBy !== m.assignee) {
    push(m.createdBy, {
      kind: 'done', missionId: m.id, tag: 'done-' + m.id,
      title: 'MISSIONE COMPIUTA',
      body: `${req.user.name} ha completato "${m.title}"` + (m.reward ? ` e ha guadagnato ${money(m.reward)}` : ''),
    });
  }
});

app.post('/api/missions/:id/cancel', auth, async (req, res) => {
  const m = findMission(req, res); if (!m) return;
  if (m.createdBy !== req.userId && m.assignee !== req.userId) return res.status(403).end();
  m.status = m.createdBy === req.userId ? 'annullata' : 'rifiutata';
  m.completedAt = now();
  persist();
  res.json(m);
  const to = m.createdBy === req.userId ? m.assignee : m.createdBy;
  if (to !== req.userId) push(to, {
    kind: 'cancel', missionId: m.id, tag: 'mission-' + m.id,
    title: m.status === 'annullata' ? 'MISSIONE ANNULLATA' : 'MISSIONE FALLITA',
    body: `${req.user.name} ha ${m.status === 'annullata' ? 'annullato' : 'rifiutato'} "${m.title}"`,
  });
});

app.delete('/api/missions/:id', auth, (req, res) => {
  const m = findMission(req, res); if (!m) return;
  if (m.createdBy !== req.userId) return res.status(403).end();
  db.missions = db.missions.filter(x => x.id !== m.id);
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- luoghi
app.post('/api/places', auth, (req, res) => {
  const p = cleanPlace(req.body);
  if (!p) return res.status(400).end();
  const place = { id: uid(), ...p, name: clampStr(req.body.name, 60) || p.label, type: clampStr(req.body.type, 20) || 'pin', by: req.userId };
  db.places.push(place);
  persist();
  res.json(place);
});
app.delete('/api/places/:id', auth, (req, res) => {
  db.places = db.places.filter(p => p.id !== req.params.id);
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- banca / negozio
app.post('/api/transfer', auth, async (req, res) => {
  const amount = Math.round(Number(req.body.amount) || 0);
  const to = other(req.userId);
  if (amount <= 0) return res.status(400).json({ error: 'importo non valido' });
  if (req.user.balance < amount) return res.status(400).json({ error: 'fondi insufficienti' });
  const note = clampStr(req.body.note, 80);
  tx(req.userId, -amount, 'Bonifico a ' + to.name + (note ? ' · ' + note : ''));
  tx(to.id, amount, 'Bonifico da ' + req.user.name + (note ? ' · ' + note : ''));
  persist();
  res.json({ ok: true });
  push(to.id, { kind: 'money', tag: 'money', title: 'BONIFICO RICEVUTO', body: `${req.user.name} ti ha inviato ${money(amount)}` + (note ? ` · ${note}` : '') });
});

app.post('/api/rewards', auth, (req, res) => {
  const r = { id: uid(), title: clampStr(req.body.title, 80), price: Math.max(1, Math.round(Number(req.body.price) || 0)), by: req.userId };
  if (!r.title) return res.status(400).end();
  db.rewards.push(r);
  persist();
  res.json(r);
});
app.delete('/api/rewards/:id', auth, (req, res) => {
  db.rewards = db.rewards.filter(r => r.id !== req.params.id);
  persist();
  res.json({ ok: true });
});
app.post('/api/rewards/:id/buy', auth, async (req, res) => {
  const r = db.rewards.find(x => x.id === req.params.id);
  if (!r) return res.status(404).end();
  if (req.user.balance < r.price) return res.status(400).json({ error: 'fondi insufficienti' });
  tx(req.userId, -r.price, 'Acquisto: ' + r.title, r.id);
  persist();
  res.json({ ok: true });
  const to = other(req.userId);
  push(to.id, { kind: 'buy', tag: 'buy-' + r.id, title: 'ACQUISTO EFFETTUATO', body: `${req.user.name} ha riscattato "${r.title}" (${money(r.price)}). Tocca a te!` });
});

// ---------------------------------------------------------------- calendario
function cleanEvent(b) {
  return {
    title: clampStr(b.title, 80) || 'Appuntamento',
    start: Number(b.start) || now(),
    end: b.end ? Number(b.end) : null,
    allDay: !!b.allDay,
    who: ['entrambi', ...db.users.map(u => u.id)].includes(b.who) ? b.who : 'entrambi',
    place: cleanPlace(b.place),
    notes: clampStr(b.notes, 400),
    remind: b.remind == null ? 30 : Math.max(0, Number(b.remind) || 0), // minuti prima, 0 = niente
    category: clampStr(b.category, 20) || 'generale',
  };
}
app.post('/api/events', auth, (req, res) => {
  const e = { id: uid(), ...cleanEvent(req.body || {}), by: req.userId, reminded: false };
  db.events.push(e);
  persist();
  res.json(e);
  const to = other(req.userId);
  if (e.who !== req.userId) push(to.id, {
    kind: 'event', tag: 'event-' + e.id, title: 'NUOVO APPUNTAMENTO',
    body: `${e.title} · ${new Date(e.start).toLocaleString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: process.env.TZ || 'Europe/Rome' })}`,
  });
});
app.patch('/api/events/:id', auth, (req, res) => {
  const e = db.events.find(x => x.id === req.params.id);
  if (!e) return res.status(404).end();
  Object.assign(e, cleanEvent({ ...e, ...req.body }), { reminded: false });
  persist();
  res.json(e);
});
app.delete('/api/events/:id', auth, (req, res) => {
  db.events = db.events.filter(e => e.id !== req.params.id);
  persist();
  res.json({ ok: true });
});

// promemoria appuntamenti
setInterval(() => {
  if (!db || !db.setup) return;
  const t = now();
  let changed = false;
  for (const e of db.events) {
    if (e.reminded || !e.remind) continue;
    const at = e.start - e.remind * 60000;
    if (t >= at && t < e.start + 3600000) {
      e.reminded = true; changed = true;
      const targets = e.who === 'entrambi' ? db.users.map(u => u.id) : [e.who];
      const when = e.remind >= 60 ? `tra ${Math.round(e.remind / 60)} h` : `tra ${e.remind} min`;
      targets.forEach(id => push(id, { kind: 'event', tag: 'event-' + e.id, title: 'PROMEMORIA · ' + e.title.toUpperCase(), body: `${when}` + (e.place ? ` · ${e.place.label}` : '') }));
    }
  }
  if (changed) persist();
}, 30000);

// ---------------------------------------------------------------- calendari esterni (iCloud ecc.)
const extEvents = {}; // calId -> [eventi], solo in memoria
async function syncCalendar(cal) {
  try {
    extEvents[cal.id] = await fetchCalendar(cal);
    cal.lastSync = now(); cal.count = extEvents[cal.id].length;
    const hadError = !!cal.lastError; cal.lastError = null;
    return hadError;
  } catch (e) {
    const changed = cal.lastError !== e.message;
    cal.lastError = e.message;
    return changed;
  }
}
async function syncAll() {
  if (!db?.calendars?.length) return;
  let changed = false;
  for (const c of db.calendars) changed = (await syncCalendar(c)) || changed;
  if (changed) persist(); else { db.version++; broadcast({ type: 'sync', version: db.version }); }
}
setInterval(syncAll, 15 * 60 * 1000);

app.post('/api/calendars', auth, async (req, res) => {
  const url = clampStr(req.body.url, 1000).trim();
  if (!/^(webcals?|https?):\/\//i.test(url)) return res.status(400).json({ error: 'Il link deve iniziare con webcal:// o https://' });
  const cal = { id: uid(), url, name: clampStr(req.body.name, 40) || 'Calendario iPhone', color: COLOR.test(req.body.color || '') ? req.body.color : '#7ad3f0' };
  try { extEvents[cal.id] = await fetchCalendar(cal); }
  catch (e) { return res.status(400).json({ error: 'Calendario non leggibile: ' + e.message }); }
  cal.lastSync = now(); cal.count = extEvents[cal.id].length; cal.lastError = null;
  db.calendars.push(cal);
  persist();
  res.json(cal);
});
app.delete('/api/calendars/:id', auth, (req, res) => {
  db.calendars = db.calendars.filter(c => c.id !== req.params.id);
  delete extEvents[req.params.id];
  persist();
  res.json({ ok: true });
});
app.post('/api/calendars/sync', auth, async (req, res) => { await syncAll(); res.json({ ok: true }); });

// feed .ics per il Calendario di iPhone (Impostazioni › Calendario › Account › Calendario sottoscritto)
app.get('/api/calendar.ics', (req, res) => {
  const userId = keyUser(req.query.k);
  if (!userId) return res.status(401).type('text').send('Chiave non valida');
  res.set('Content-Type', 'text/calendar; charset=utf-8').send(buildIcs(db, userId));
});

// ---------------------------------------------------------------- bambina
const babyCollections = { feeds: 'feeds', meds: 'meds', diapers: 'diapers', sleeps: 'sleeps' };
const openSleep = () => db.sleeps.find(x => !x.end);
function addBaby(col, b, user) {
  const item = { id: uid(), ts: Number(b.ts) || now(), by: user.id, notes: clampStr(b.notes, 200) };
  if (col === 'feeds') Object.assign(item, { kind: clampStr(b.kind, 20) || 'biberon', amount: Number(b.amount) || 0, unit: clampStr(b.unit, 8) || 'ml', side: clampStr(b.side, 10), minutes: Number(b.minutes) || 0, food: clampStr(b.food, 60) });
  if (col === 'meds') Object.assign(item, { medId: clampStr(b.medId, 30), name: clampStr(b.name, 40), dose: clampStr(b.dose, 20), unit: clampStr(b.unit, 12) });
  if (col === 'diapers') Object.assign(item, { kind: clampStr(b.kind, 20) || 'pipì' });
  if (col === 'sleeps') {
    const end = Number(b.end) || null;
    Object.assign(item, { end: end && end > item.ts ? end : null, endBy: end ? user.id : null });
    if (!item.end) db.sleeps.forEach(x => { if (!x.end) { x.end = Math.max(x.ts + 60000, Math.min(item.ts, now())); x.endBy = user.id; } });
  }
  db[col].unshift(item);
  db[col].sort((a, b) => b.ts - a.ts);
  db[col] = db[col].slice(0, 2000);
  persist();
  const to = other(user.id);
  const n = db.settings.babyName;
  const msg = col === 'feeds' ? `${n} ha mangiato${item.amount ? ` ${item.amount} ${item.unit}` : ''} (${item.kind})`
    : col === 'meds' ? `${n}: dato ${item.name}${item.dose ? ` ${item.dose} ${item.unit}` : ''}`
    : col === 'sleeps' ? (item.end ? `${n}: pisolino di ${durTxt(item.end - item.ts)}` : `${n} si è addormentata${now() - item.ts > 120000 ? ` ${durTxt(now() - item.ts)} fa` : ''} 😴`)
    : `${n}: cambio pannolino (${item.kind})`;
  push(to.id, { kind: 'baby', tag: 'baby-' + col, title: 'AGGIORNAMENTO · ' + n.toUpperCase(), body: `${msg} — registrato da ${user.name}`, silent: true });
  return item;
}
// fine pisolino (sveglia)
function endSleep(user, ts) {
  const s = openSleep();
  if (!s) return null;
  s.end = Math.max(s.ts + 60000, Number(ts) || now());
  s.endBy = user.id;
  persist();
  const n = db.settings.babyName;
  push(other(user.id).id, { kind: 'baby', tag: 'baby-sleeps', title: 'AGGIORNAMENTO · ' + n.toUpperCase(), body: `${n} si è svegliata: ha dormito ${durTxt(s.end - s.ts)} — registrato da ${user.name}`, silent: true });
  return s;
}
app.post('/api/sleep/end', auth, (req, res) => {
  const s = endSleep(req.user, (req.body || {}).ts);
  if (!s) return res.status(409).json({ error: 'Non sta dormendo' });
  res.json(s);
});
app.patch('/api/baby/sleeps/:id', auth, (req, res) => {
  const s = db.sleeps.find(x => x.id === req.params.id);
  if (!s) return res.status(404).end();
  const b = req.body || {};
  if (b.ts) s.ts = Number(b.ts);
  if ('end' in b) s.end = b.end ? Math.max(s.ts + 60000, Number(b.end)) : null;
  if ('notes' in b) s.notes = clampStr(b.notes, 200);
  if (!s.end && db.sleeps.some(x => x !== s && !x.end)) return res.status(409).json({ error: 'C’è già un pisolino in corso' });
  db.sleeps.sort((a, b) => b.ts - a.ts);
  persist();
  res.json(s);
});
app.post('/api/baby/:kind', auth, (req, res) => {
  const col = babyCollections[req.params.kind];
  if (!col) return res.status(404).end();
  res.json(addBaby(col, req.body || {}, req.user));
});

// ---------------------------------------------------------------- azioni rapide (Comandi iPhone, widget, Siri)
// a=nanna (avvia/chiude pisolino) | a=dorme | a=sveglia
// /api/quick?k=CHIAVE&a=latte&ml=120 | a=seno&lato=sx | a=pappa | a=med&med=<id o nome>[&dose=2,5] | a=pannolino&tipo=cacca | a=stato
const TZ = process.env.TZ || 'Europe/Rome';
const hhmm = ts => new Date(ts).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
function durTxt(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h} h${r ? ` ${r} min` : ''}`;
}
function sleepStatus() {
  const s = db.sleeps[0];
  if (!s) return '';
  if (!s.end) return `Dorme da ${durTxt(now() - s.ts)} (dalle ${hhmm(s.ts)})`;
  const t0 = todayStart();
  const tot = db.sleeps.filter(x => x.end && x.end > t0).reduce((a, x) => a + x.end - Math.max(x.ts, t0), 0);
  return `Sveglia da ${durTxt(now() - s.end)} (ultimo pisolino ${durTxt(s.end - s.ts)})` + (tot ? `\nOggi ha dormito ${durTxt(tot)}` : '');
}
function agoTxt(ts) {
  const m = Math.round((now() - ts) / 60000);
  if (m < 1) return 'adesso';
  if (m < 60) return `${m} min fa`;
  const h = Math.floor(m / 60), r = m % 60;
  return h < 24 ? `${h} h${r ? ` ${r} min` : ''} fa` : `${Math.floor(h / 24)} g fa`;
}
function todayStart() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: TZ }));
  return now() - ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000;
}
function medStatus(mt) {
  const last = db.meds.find(x => x.medId === mt.id || (!x.medId && x.name === mt.name));
  if (!last) return `${mt.name}: mai data`;
  const next = mt.intervalH ? last.ts + mt.intervalH * 3600000 : null;
  return `${mt.name}: ${hhmm(last.ts)} (${agoTxt(last.ts)})` + (next && next > now() ? ` · prossima dalle ${hhmm(next)}` : next ? ' · si può dare' : '');
}
function babyStatus() {
  const n = db.settings.babyName, f = db.feeds[0], d = db.diapers[0];
  const t0 = todayStart(), today = db.feeds.filter(x => x.ts >= t0);
  const ml = today.reduce((s, x) => s + (x.unit === 'ml' ? x.amount : 0), 0);
  return [
    `${n} · ultimo pasto: ${f ? `${hhmm(f.ts)} (${agoTxt(f.ts)})${f.amount ? `, ${f.amount} ${f.unit}` : ''}` : 'nessuno'}`,
    `Oggi: ${today.length} ${today.length === 1 ? "pasto" : "pasti"}${ml ? `, ${ml} ml` : ''}`,
    ...db.medTypes.map(medStatus),
    d ? `Pannolino: ${agoTxt(d.ts)} (${d.kind})` : '',
    sleepStatus(),
  ].filter(Boolean).join('\n');
}
app.all('/api/quick', (req, res) => {
  const q = { ...req.query, ...(typeof req.body === 'object' ? req.body : {}) };
  const userId = Object.keys(db.shortcutKeys || {}).find(u => db.shortcutKeys[u] === q.k);
  const user = userId && userById(userId);
  if (!user) return res.status(401).type('text').send('Chiave non valida: copia di nuovo il link dall’app');
  const a = String(q.a || '').toLowerCase();
  const say = t => res.type('text').send(t);
  if (a === 'stato') return say(babyStatus());
  if (['nanna', 'pisolino', 'dorme', 'sveglia', 'sveglio'].includes(a)) {
    const n = db.settings.babyName, open = openSleep();
    const wantEnd = a.startsWith('svegli') || (a !== 'dorme' && open);
    if (wantEnd) {
      if (!open) return say(`${n} risulta già sveglia. Tocca "Nanna" quando si addormenta.`);
      const s = endSleep(user);
      return say(`☀ ${n} sveglia alle ${hhmm(s.end)}\nHa dormito ${durTxt(s.end - s.ts)} (dalle ${hhmm(s.ts)})`);
    }
    if (open) return say(`${n} sta già dormendo da ${durTxt(now() - open.ts)}.`);
    const prev = db.sleeps.find(x => x.end);
    const it = addBaby('sleeps', {}, user);
    return say(`😴 ${n} dorme dalle ${hhmm(it.ts)}` + (prev ? `\nEra sveglia da ${durTxt(it.ts - prev.end)}` : ''));
  }
  const map = { latte: 'feeds', biberon: 'feeds', seno: 'feeds', pappa: 'feeds', med: 'meds', medicina: 'meds', pannolino: 'diapers' };
  const col = map[a];
  if (!col) return res.status(400).type('text').send('Azione sconosciuta');
  // protezione dal doppio tocco: stessa azione entro 2 minuti
  const recent = db[col].find(x => x.by === user.id && now() - x.ts < 120000 && x.ts <= now());
  const sameKind = recent && (col !== 'meds' || recent.medId === String(q.med) || recent.name.toLowerCase() === String(q.med || '').toLowerCase());
  if (sameKind && !q.ancora) return say(`Già registrato ${agoTxt(recent.ts)}: non l'ho aggiunto di nuovo.`);
  const n = db.settings.babyName;
  if (col === 'feeds') {
    const kind = a === 'seno' ? 'seno' : a === 'pappa' ? 'pappa' : 'biberon';
    const amount = Number(String(q.ml || q.g || q.quantita || '').replace(',', '.')) || 0;
    const it = addBaby('feeds', { kind, amount, unit: kind === 'pappa' ? 'g' : 'ml', side: q.lato || '', minutes: Number(q.min) || 0, food: q.cibo || '' }, user);
    const t0 = todayStart(), today = db.feeds.filter(x => x.ts >= t0);
    const ml = today.reduce((s, x) => s + (x.unit === 'ml' ? x.amount : 0), 0);
    return say(`✓ ${n}: ${kind}${it.amount ? ` ${it.amount} ${it.unit}` : ''}${it.side ? ` (${it.side})` : ''} alle ${hhmm(it.ts)}\nOggi: ${today.length} ${today.length === 1 ? "pasto" : "pasti"}${ml ? `, ${ml} ml` : ''}`);
  }
  if (col === 'meds') {
    const key = String(q.med || '').toLowerCase();
    const mt = db.medTypes.find(m => m.id === q.med || m.name.toLowerCase() === key) || db.medTypes.find(m => key && m.name.toLowerCase().startsWith(key));
    if (!mt && !q.med) return res.status(400).type('text').send('Manca la medicina');
    const name = mt ? mt.name : String(q.med);
    const last = db.meds.find(x => (mt && x.medId === mt.id) || x.name.toLowerCase() === name.toLowerCase());
    const early = mt && mt.intervalH && last && now() - last.ts < mt.intervalH * 3600000;
    const it = addBaby('meds', { medId: mt?.id || '', name, dose: q.dose || mt?.dose || '', unit: q.unita || mt?.unit || '' }, user);
    return say(`✓ ${n}: ${name}${it.dose ? ` ${it.dose} ${it.unit}` : ''} alle ${hhmm(it.ts)}` +
      (early ? `\n⚠ ATTENZIONE: la dose precedente era ${agoTxt(last.ts)}, l'intervallo indicato è ${mt.intervalH} h` :
        mt?.intervalH ? `\nProssima dose dalle ${hhmm(it.ts + mt.intervalH * 3600000)}` : ''));
  }
  const kind = ['pipì', 'pipi', 'cacca', 'entrambi'].includes(String(q.tipo).toLowerCase()) ? String(q.tipo).toLowerCase().replace('pipi', 'pipì') : 'pipì';
  const it = addBaby('diapers', { kind }, user);
  return say(`✓ ${n}: pannolino (${it.kind}) alle ${hhmm(it.ts)}`);
});

app.delete('/api/baby/:kind/:id', auth, (req, res) => {
  const col = babyCollections[req.params.kind];
  if (!col) return res.status(404).end();
  db[col] = db[col].filter(x => x.id !== req.params.id);
  persist();
  res.json({ ok: true });
});
app.post('/api/medtypes', auth, (req, res) => {
  const b = req.body || {};
  const m = { id: uid(), name: clampStr(b.name, 40), dose: clampStr(b.dose, 20), unit: clampStr(b.unit, 12) || 'ml', intervalH: Math.max(0, Number(b.intervalH) || 0) };
  if (!m.name) return res.status(400).end();
  db.medTypes.push(m);
  persist();
  res.json(m);
});
app.delete('/api/medtypes/:id', auth, (req, res) => {
  db.medTypes = db.medTypes.filter(m => m.id !== req.params.id);
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------- archivio cifrato
require('./vault')(app, { db: () => db, auth, persist, persistQuiet, push, other, store, limited, fail, succeed, waitMsg, checkPin, broadcast, ipOf });

// ---------------------------------------------------------------- statici
const pub = path.join(__dirname, '..', 'public');
app.use('/vendor/tesseract', express.static(path.join(__dirname, '..', 'node_modules', 'tesseract.js', 'dist'), { maxAge: '30d', index: false }));
app.use('/vendor/tesseract-core', express.static(path.join(__dirname, '..', 'node_modules', 'tesseract.js-core'), { maxAge: '30d', index: false }));
app.use('/vendor/tesseract-lang', express.static(path.join(__dirname, '..', 'node_modules', '@tesseract.js-data', 'ita', '4.0.0_best_int'), { maxAge: '30d', index: false }));
app.use('/vendor/pdfjs', express.static(path.join(__dirname, '..', 'node_modules', 'pdfjs-dist'), { maxAge: '30d', index: false }));
app.use('/vendor/maplibre', express.static(path.join(__dirname, '..', 'node_modules', 'maplibre-gl', 'dist'), { maxAge: '30d' }));
app.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(pub, 'sw.js')); });
app.use(express.static(pub, { maxAge: 0 }));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(pub, 'index.html')));

// ---------------------------------------------------------------- avvio
(async () => {
  db = (await store.load()) || emptyDb();
  db = { ...emptyDb(), ...db, settings: { ...emptyDb().settings, ...(db.settings || {}) } };
  // migrazione: token in chiaro -> hash
  for (const [k, v] of Object.entries(db.tokens || {})) if (typeof v === 'string') { delete db.tokens[k]; db.tokens[tokHash(k)] = { u: v, c: now(), l: now() }; }
  for (const v of Object.values(db.tokens || {})) if (!v.id) { v.id = uid(); v.ua = v.ua || 'dispositivo (accesso precedente)'; }
  initVapid();
  await store.save(db);
  syncAll().catch(() => {});
  app.listen(PORT, () => console.log(`Missioni in ascolto su :${PORT} (storage: ${store.kind})`));
  // Render (piano gratuito) spegne il servizio dopo 15 min senza traffico: un ping periodico
  // lo tiene sveglio, così promemoria e notifiche partono sempre.
  const ext = process.env.RENDER_EXTERNAL_URL || process.env.KEEPALIVE_URL;
  if (ext) setInterval(() => fetch(ext + '/api/ping').catch(() => {}), 10 * 60 * 1000);
})();
