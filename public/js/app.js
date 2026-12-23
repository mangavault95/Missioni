import { ICONS, MISSION_TYPES, PLACE_TYPES, icon } from './icons.js';
import { buildStyle, POI_CATS } from './mapstyle.js';
import { CATS, searchAddress, nearby, reverse } from './geo.js';
import {
  $, esc, money, haversine, fmtDist, fmtTime, fmtDay, fmtWhen, dayKey, startOfDay, MESI, ago, until, dur,
  toLocalInput, fromLocalInput, getPath, setPath, rid, isIOS, navUrl, NAV_APPS, urlB64ToUint8Array,
} from './util.js';
import { sfx } from './sfx.js';
import * as VX from './vault.js';
import * as DV from './docview.js';

// =====================================================================  stato
let S = null;                         // stato dal server
let token = localStorage.getItem('token');
const ui = {
  tab: 'mappa',
  view: 'list',                       // vista dentro il tab
  sub: 'perme',                       // sotto-tab missioni
  missionId: null,
  draft: null,                        // bozza missione
  editId: null,
  sheet: null,                        // {type, data}
  pp: {},                             // stato dei place-picker
  mapPick: null,                      // chiave del picker in attesa di un punto sulla mappa
  pos: null,                          // posizione GPS
  cal: { month: null, sel: dayKey(Date.now()) },
  selMarker: null,
};
const pref = {
  get geo() { return localStorage.getItem('geo') === '1'; },
  set geo(v) { localStorage.setItem('geo', v ? '1' : '0'); },
  get share() { return localStorage.getItem('share') === '1'; },
  set share(v) { localStorage.setItem('share', v ? '1' : '0'); },
};

const me = () => S.users.find(u => u.id === S.me);
const partner = () => S.users.find(u => u.id !== S.me);
const user = id => S.users.find(u => u.id === id) || { name: '?', initial: '?', color: '#f27ebd' };
const HEARTS = ['', 'lo apprezzerà', 'apprezzerà molto', 'apprezzerà tantissimo'];
const heartsStr = n => '♥'.repeat(n);
const refPos = () => ui.pos || S?.settings.home || null;

// =====================================================================  API
async function api(method, url, body) {
  const r = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && token) { logout(true); throw new Error('sessione scaduta'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Errore'); toast('ERRORE', e.message, 'err'); throw e; }
  return j;
}
async function refresh() {
  S = await api('GET', '/api/state');
  applyState();
}

// =====================================================================  toast / overlay
function toast(title, body = '', cls = '', ms = 3000) {
  const host = $('#toasts');
  while (host.children.length >= 2) host.lastElementChild.remove();
  const el = document.createElement('div');
  el.className = 'toast ' + cls;
  el.innerHTML = `<div class="tt">${esc(title)}</div>${body ? `<div class="tb">${esc(body)}</div>` : ''}`;
  $('#toasts').prepend(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, ms);
}
function showPassed({ title, reward, hearts, who, fail }) {
  const ov = $('#overlay');
  ov.innerHTML = `<div class="passed ${fail ? 'fail' : ''}" data-act="closeOverlay">
    <div class="band">
      <div class="big">${fail ? 'Missione<br>fallita' : 'Missione<br>compiuta'}</div>
      <div class="what">${esc(title)}</div>
      ${reward ? `<div class="cashup">+${money(reward)}</div>` : ''}
      ${hearts ? `<div class="hearts">${heartsStr(hearts)} ${esc(who)} ${HEARTS[hearts]}</div>` : ''}
    </div>
    <div class="tap">Tocca per continuare</div>
  </div>`;
  fail ? sfx.fail() : sfx.passed();
  clearTimeout(showPassed.t);
  showPassed.t = setTimeout(() => (ov.innerHTML = ''), 6000);
}

// =====================================================================  avvio
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'open') openUrl(e.data.url); });
  if (!token) return showLogin();
  try { S = await api('GET', '/api/state'); } catch { return showLogin(); }
  startApp();
}

async function showLogin(msg) {
  const st = await fetch('/api/status').then(r => r.json());
  const app = $('#app');
  if (!st.setup) {
    ui.setup = ui.setup || { household: '', p1: '', p1p: 'lui', p2: '', p2p: 'lei', baby: '', pin: '' };
    app.innerHTML = `<div class="splash"><div class="box">
      <div class="logo">Missioni</div>
      <div class="logo-sub">Configura la partita</div>
      ${st.ephemeral ? '<div class="card" style="border-left:3px solid var(--red);font-size:13px;margin-bottom:10px"><b>⚠ Database non collegato.</b> Imposta DATABASE_URL su Render prima di iniziare, altrimenti i dati andranno persi.</div>' : ''}
      <div class="label">Nome della famiglia</div>
      <input class="input" data-bind="setup.household" placeholder="Es. Casa Rossi">
      <div class="label">Giocatore 1</div>
      <div class="row"><input class="input" data-bind="setup.p1" placeholder="Nome">
        <select class="select w-auto" data-bind="setup.p1p" style="width:90px"><option value="lui">Lui</option><option value="lei">Lei</option></select></div>
      <div class="label">Giocatore 2</div>
      <div class="row"><input class="input" data-bind="setup.p2" placeholder="Nome">
        <select class="select w-auto" data-bind="setup.p2p" style="width:90px"><option value="lei">Lei</option><option value="lui">Lui</option></select></div>
      <div class="label">Nome della bimba</div>
      <input class="input" data-bind="setup.baby" placeholder="Es. Sofia">
      <div class="label">PIN condiviso <small>lo userete entrambi per entrare</small></div>
      <input class="input pin" data-bind="setup.pin" inputmode="numeric" type="password" maxlength="12" placeholder="••••••">
      <div style="height:18px"></div>
      <button class="btn primary" data-act="doSetup">Inizia la partita</button>
    </div></div>`;
    return;
  }
  ui.login = ui.login || { userId: st.users[0]?.id, pin: '' };
  app.innerHTML = `<div class="splash"><div class="box">
    <div class="logo">Missioni</div>
    <div class="logo-sub">${esc(st.household)}</div>
    <div class="label">Scegli il personaggio</div>
    <div class="players">${st.users.map(u => `<button class="${u.id === ui.login.userId ? 'on' : ''}" data-act="pickPlayer" data-id="${u.id}">
      <span class="av" style="background:${esc(u.color)}">${esc(u.initial)}</span>${esc(u.name)}</button>`).join('')}</div>
    <div class="label">PIN</div>
    <input class="input pin" data-bind="login.pin" inputmode="numeric" type="password" maxlength="12" placeholder="••••" id="pinInput">
    ${msg ? `<div class="note" style="color:var(--red)">${esc(msg)}</div>` : ''}
    <div style="height:16px"></div>
    <button class="btn primary" data-act="doLogin">Entra</button>
  </div></div>`;
}

function logout(silent) {
  try { lockVault(); } catch {}
  if (!silent && token) fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  token = null; localStorage.removeItem('token');
  location.reload();
}

let es = null;
function startApp() {
  $('#app').innerHTML = `
    <header class="topbar"><div class="topbar-in" id="topbar"></div></header>
    <section class="panel hide" id="panel"></section>
    <div class="mapui" id="mapui"></div>
    <div id="sheet"></div>`;
  initMap();
  applyState();
  connectStream();
  if (pref.geo) startGeo();
  const p = new URLSearchParams(location.search);
  if (p.get('mission')) openUrl(location.search);
  if ((window.Notification?.permission !== 'granted' || !S.hasPush) && !localStorage.pushAsked) {
    localStorage.pushAsked = 1;
    setTimeout(() => toast('ATTIVA LE NOTIFICHE', 'Vai in PROFILO › Notifiche per ricevere le missioni anche ad app chiusa.', '', 6500), 1500);
  }
}

// lo stream live si apre con un biglietto monouso (il token vero non va mai nell'URL)
let streamTimer = null;
async function connectStream() {
  clearTimeout(streamTimer); es?.close(); es = null;
  if (!token) return;
  let t;
  try { t = (await api('POST', '/api/stream-ticket')).ticket; } catch { if (token) streamTimer = setTimeout(connectStream, 8000); return; }
  es = new EventSource('/api/stream?t=' + encodeURIComponent(t));
  es.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'sync' && msg.version !== S.version) refresh().catch(() => {});
    if (msg.type === 'notify') onNotify(msg);
    if (msg.type === 'vault' && !VX.isOpen() && ui.tab === 'archivio') vaultEnter().catch(() => {});
    if (msg.type === 'vault' && msg.by !== S.me && VX.isOpen()) { clearTimeout(es._vt); es._vt = setTimeout(() => loadDocs().then(() => { if (ui.tab === 'archivio' && !ui.sheet) renderPanel(true); }).catch(() => {}), 800); }
  };
  es.onerror = () => { es?.close(); clearTimeout(streamTimer); streamTimer = setTimeout(connectStream, 4000); };
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S && token) refresh().catch(() => {}); });

function onNotify(n) {
  if (n.kind === 'near') { sfx.near(); toast(n.title, n.body, '', 8000); }
  else if (n.kind === 'mission') { sfx.newMission(); toast(n.title, n.body, '', 6000); }
  else if (n.kind === 'done') { sfx.cash(); toast(n.title, n.body, '', 6000); }
  else if (n.kind === 'cancel') { sfx.fail(); toast(n.title, n.body, 'err'); }
  else if (n.kind === 'money' || n.kind === 'buy') { sfx.cash(); toast(n.title, n.body, '', 6000); }
  else toast(n.title, n.body);
  if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
}

function openUrl(url) {
  const p = new URLSearchParams(url.includes('?') ? url.split('?')[1] : url);
  const id = p.get('mission');
  if (id && S.missions.find(m => m.id === id)) openMission(id);
  history.replaceState(null, '', '/');
}

// =====================================================================  render principale
function applyState() {
  if (S.pinWeak && !ui.sheet && localStorage.pinNag !== todayStr()) { localStorage.pinNag = todayStr(); setTimeout(() => { if (!ui.sheet) openSheet('pin', { old: '', p1: '', p2: '', weak: true }); }, 1200); }
  renderTopbar();
  const editing = ui.view === 'form' || ui.sheet || document.activeElement?.matches('input,textarea,select');
  if (!editing) renderPanel(true);
  renderMapUI();
  syncMarkers();
  checkProximity();
}

const TABS = () => [
  ['mappa', 'Mappa'], ['missioni', 'Missioni'], ['bimba', S.settings.babyName || 'Bimba'],
  ['archivio', 'Archivio'], ['profilo', 'Profilo'],
];

function renderTopbar() {
  const m = me();
  const unseen = S.missions.filter(x => x.assignee === S.me && x.status === 'attiva' && !x.seen).length;
  const active = S.missions.filter(x => x.assignee === S.me && x.status === 'attiva').length;
  $('#topbar').innerHTML = `
    <div class="brand"><span class="av" style="background:${esc(m.color)}">${esc(m.initial)}</span></div>
    <nav class="tabs">${TABS().map(([k, l]) => `<button class="tab ${ui.tab === k ? 'on' : ''}" data-act="tab" data-tab="${k}">${esc(l)}${k === 'missioni' && active ? `<span class="dot ${unseen ? 'new' : ''}"></span>` : ''}</button>`).join('')}</nav>
    <div class="cash">${money(m.balance)}</div>`;
  $('#topbar .tab.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}

function renderPanel(keepScroll) {
  const panel = $('#panel');
  const hidden = ui.tab === 'mappa';
  setTimeout(draftPopup);
  panel.classList.toggle('hide', hidden);
  $('#map').classList.toggle('blurred', !hidden && innerWidth < 900);
  if (hidden) return;
  const top = panel.scrollTop;
  const v = {
    missioni: () => ui.view === 'form' ? viewMissionForm() : ui.view === 'detail' ? viewMissionDetail() : viewMissions(),
    bimba: viewBaby, archivio: viewArchive, profilo: viewProfile,
  }[ui.tab] || viewBaby;
  panel.innerHTML = v();
  if (keepScroll) panel.scrollTop = top; else panel.scrollTop = 0;
}

function go(tab, view = 'list', extra = {}) {
  Object.assign(ui, { tab, view }, extra);
  if (tab !== 'missioni' || view !== 'form') { ui.draft = null; ui.editId = null; }
  renderTopbar();
  renderPanel(false);
  renderMapUI();
  syncMarkers();
  draftPopup();
}

// =====================================================================  componenti
function missionCard(m, opts = {}) {
  const creator = user(m.createdBy);
  const isNew = m.assignee === S.me && !m.seen && m.status === 'attiva';
  const firstPlace = m.objectives.find(o => o.place && !o.done)?.place || m.objectives.find(o => o.place)?.place;
  const d = firstPlace ? haversine(refPos(), firstPlace) : null;
  const done = m.objectives.filter(o => o.done).length;
  const statusTag = m.status === 'completata' ? '<span class="tag ok">Compiuta</span>' : m.status === 'annullata' ? '<span class="tag grey">Annullata</span>' : m.status === 'rifiutata' ? '<span class="tag grey">Rifiutata</span>' : '';
  return `<div class="mcard ${opts.big ? 'big' : ''} ${m.status !== 'attiva' && !opts.big ? 'done' : ''} ${opts.click ? 'clickable' : ''}" ${opts.click ? `data-act="${opts.click}" data-id="${m.id}"` : ''}>
    ${isNew ? '<div class="corner"><span class="tag new">Nuova missione</span></div>' : statusTag ? `<div class="corner">${statusTag}</div>` : ''}
    ${m.subtitle || m.urgency !== 'normale' ? `<div class="sub">${m.urgency !== 'normale' ? `<span class="tag ${m.urgency}">${m.urgency}</span> ` : ''}${esc(m.subtitle)}</div>` : ''}
    <div class="hd"><span class="av" style="background:${esc(creator.color)}">${esc(creator.initial)}</span><h3>${esc(m.title)}</h3>
      ${opts.typeIcon !== false ? `<span class="typeic">${icon(m.type)}</span>` : ''}</div>
    ${m.reward || m.hearts ? `<div class="rw"><span class="plus">+</span>${m.reward ? `<span class="money">${money(m.reward)}</span>` : ''}${m.hearts ? `<span class="hearts">${heartsStr(m.hearts)}</span> ${esc(creator.name)} ${HEARTS[m.hearts]}` : ''}</div>` : ''}
    ${m.objectives[0]?.text ? `<p>${esc(m.objectives[0].text)}</p>` : ''}
    ${m.details && opts.big ? `<p class="muted">${esc(m.details)}</p>` : m.details && !m.objectives[0]?.text ? `<p>${esc(m.details)}</p>` : ''}
    <div class="ft">${ICONS.pin}<span class="grow">${firstPlace ? esc(firstPlace.label) : 'Nessuna posizione'}${m.objectives.length > 1 ? ` · obiettivi ${done}/${m.objectives.length}` : ''}</span>
      ${m.due && m.status === 'attiva' ? `<span class="${m.due < Date.now() ? 'neg' : ''}">entro ${fmtWhen(m.due)}</span>` : ''}
      ${d != null && m.status === 'attiva' ? `<b>${fmtDist(d)}</b>` : ''}
      ${m.createdBy === S.me && m.assignee !== S.me ? `<span class="muted">per ${esc(user(m.assignee).name)}</span>` : ''}
      ${opts.preview ? '<span class="muted">Anteprima</span>' : ''}</div>
  </div>`;
}

function seg(path, options, current, after = '') {
  return `<div class="seg">${options.map(([v, l]) => `<button class="${String(current) === String(v) ? 'on' : ''}" data-act="seg" data-path="${path}" data-val="${esc(v)}" ${after ? `data-after="${after}"` : ''}>${l}</button>`).join('')}</div>`;
}
function openExt(url) { const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); }
function toggle(act, on, extra = '') { return `<button class="toggle ${on ? 'on' : ''}" data-act="${act}" ${extra}></button>`; }

// ---------- place picker ----------
function getPickPlace(key) {
  if (key.startsWith('obj:')) return ui.draft?.objectives.find(o => o.id === key.slice(4))?.place || null;
  if (key === 'home') return S.settings.home;
  return ui.sheet?.data?.place || null;
}
function setPickPlace(key, place) {
  if (key.startsWith('obj:')) {
    const o = ui.draft?.objectives.find(o => o.id === key.slice(4));
    if (o) o.place = place;
    updatePreview();
  } else if (key === 'home') {
    api('PATCH', '/api/settings', { home: place }).then(() => toast('CASA AGGIORNATA', place?.label || ''));
    S.settings.home = place;
  } else if (ui.sheet) ui.sheet.data.place = place;
  const st = ui.pp[key]; if (st) { st.res = null; st.q = ''; }
  const inp = document.querySelector(`[data-pp="${key}"]`); if (inp) inp.value = '';
  renderPP(key);
  syncMarkers(); draftPopup();
  if (place && map) map.flyTo({ center: [place.lng, place.lat], zoom: Math.max(map.getZoom(), 15) });
}
function placePicker(key, placeholder = 'Cerca un luogo, un indirizzo o tocca la mappa') {
  const saved = S.places.slice(0, 8);
  return `<div class="pp">
    <div class="search">${ICONS.search}<input class="input" data-pp="${key}" placeholder="${esc(placeholder)}" autocomplete="off"></div>
    <div class="chips">
      <button class="chip" data-act="ppMap" data-key="${key}">${ICONS.pin}Tocca la mappa</button>
      ${ui.pos ? `<button class="chip" data-act="ppHere" data-key="${key}">${ICONS.locate}Qui</button>` : ''}
      ${S.settings.home && key !== 'home' ? `<button class="chip" data-act="ppSaved" data-key="${key}" data-id="home">${ICONS.casa}Casa</button>` : ''}
      ${saved.map(p => `<button class="chip" data-act="ppSaved" data-key="${key}" data-id="${p.id}">${icon(p.type)}${esc(p.name)}</button>`).join('')}
    </div>
    <div class="chips">${Object.entries(CATS).map(([k, c]) => `<button class="chip ${ui.pp[key]?.cat === k ? 'on' : ''}" data-act="ppCat" data-key="${key}" data-cat="${k}">${icon(c.icon)}${c.label} vicino</button>`).join('')}</div>
    <div id="ppr-${cssKey(key)}">${ppResults(key)}</div>
    <div id="ppl-${cssKey(key)}">${ppLine(key)}</div>
  </div>`;
}
const cssKey = k => k.replace(/[^a-z0-9]/gi, '_');
function ppResults(key) {
  const st = ui.pp[key];
  if (!st) return '';
  if (st.loading) return '<div class="results"><button disabled><small>Ricerca in corso…</small></button></div>';
  if (!st.res) return '';
  if (!st.res.length) return '<div class="results"><button disabled><small>Nessun risultato</small></button></div>';
  const rp = refPos();
  return `<div class="results">${st.res.map((r, i) => `<button data-act="ppChoose" data-key="${key}" data-i="${i}"><span class="ri">${icon(r.icon)}</span><span style="flex:1;min-width:0"><b>${esc(r.label)}</b><small>${esc(r.sub || '')}</small></span><small>${rp ? fmtDist(haversine(rp, r)) : ''}</small></button>`).join('')}</div>`;
}
function ppLine(key) {
  const p = getPickPlace(key);
  return p ? `<div class="placeline">${ICONS.pin}<span>${esc(p.label)}</span>
    ${key !== 'newplace' && key !== 'home' ? `<button data-act="savePlace" data-key="${key}" title="Salva luogo">${ICONS.star}</button>` : ''}
    <button data-act="ppClear" data-key="${key}">${ICONS.close}</button></div>` : '';
}
function renderPP(key) {
  const r = document.getElementById('ppr-' + cssKey(key)); if (r) r.innerHTML = ppResults(key);
  const l = document.getElementById('ppl-' + cssKey(key)); if (l) l.innerHTML = ppLine(key);
}
let ppTimer = null;
document.addEventListener('input', e => {
  const key = e.target.dataset?.pp;
  if (!key) return;
  const q = e.target.value.trim();
  const st = ui.pp[key] = ui.pp[key] || {};
  st.cat = null;
  clearTimeout(ppTimer);
  if (q.length < 3) { st.res = null; st.loading = false; renderPP(key); return; }
  ppTimer = setTimeout(async () => {
    st.loading = true; renderPP(key);
    try { st.res = await searchAddress(q, mapCenter()); } catch { st.res = []; }
    st.loading = false; renderPP(key);
  }, 350);
});

// =====================================================================  viste: MISSIONI
function viewMissions() {
  const mine = S.missions.filter(m => m.assignee === S.me && m.status === 'attiva');
  const given = S.missions.filter(m => m.createdBy === S.me && m.assignee !== S.me && m.status === 'attiva');
  const old = S.missions.filter(m => m.status !== 'attiva').sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0)).slice(0, 40);
  const list = { perme: mine, assegnate: given, archivio: old }[ui.sub];
  const pm = partner();
  const empty = {
    perme: ['Nessuna missione', `Rilassati. Per ora ${esc(pm.name)} non ti ha chiesto niente.`],
    assegnate: ['Nessuna missione assegnata', `Crea una missione per ${esc(pm.name)}.`],
    archivio: ['Archivio vuoto', 'Le missioni concluse appariranno qui.'],
  }[ui.sub];
  return `
    ${headRow()}
    <div class="eyebrow">Missioni</div>
    <div class="h1">Lista missioni</div>
    <div class="subtabs">
      <button class="${ui.sub === 'perme' ? 'on' : ''}" data-act="sub" data-sub="perme">Per me (${mine.length})</button>
      <button class="${ui.sub === 'assegnate' ? 'on' : ''}" data-act="sub" data-sub="assegnate">Assegnate (${given.length})</button>
      <button class="${ui.sub === 'archivio' ? 'on' : ''}" data-act="sub" data-sub="archivio">Archivio</button>
    </div>
    ${list.length ? list.map(m => missionCard(m, { click: 'openMission' })).join('') : `<div class="empty"><div class="big">${empty[0]}</div>${empty[1]}</div>`}
    <div class="stick"><button class="btn primary" data-act="newMission">${ICONS.plus} Nuova missione</button></div>`;
}

function headRow() {
  const m = me();
  const danger = S.missions.some(x => x.assignee === S.me && x.status === 'attiva' && x.urgency === 'pericolo');
  return `<div class="headrow"><span class="av" style="background:${esc(m.color)}">${esc(m.initial)}</span>
    <span class="name">${esc(m.name)}</span>${danger ? '<span class="tag pericolo">Pericolo</span>' : ''}<span class="grow"></span>
    <button data-act="tab" data-tab="profilo" style="color:var(--muted);width:20px">${ICONS.user}</button></div>`;
}

function viewMissionDetail() {
  const m = S.missions.find(x => x.id === ui.missionId);
  if (!m) { ui.view = 'list'; return viewMissions(); }
  const mineToDo = m.assignee === S.me && m.status === 'attiva';
  const mineCreated = m.createdBy === S.me;
  const rp = refPos();
  const nextPlace = m.objectives.find(o => o.place && !o.done)?.place || m.objectives.find(o => o.place)?.place;
  return `
    ${headRow()}
    <button class="crumb" data-act="backList">${ICONS.back} Missioni</button>
    <div class="eyebrow">${m.assignee === S.me ? `Da ${esc(user(m.createdBy).name)}` : `Per ${esc(user(m.assignee).name)}`} · ${fmtWhen(m.createdAt)}</div>
    <div style="height:8px"></div>
    ${missionCard(m, { big: true })}
    <div class="label">Obiettivi</div>
    <div class="objlist">${m.objectives.length ? m.objectives.map(o => `<div class="objitem">
      <button class="ck ${o.done ? 'on' : ''}" ${m.status === 'attiva' ? `data-act="toggleObj" data-id="${m.id}" data-oid="${o.id}"` : ''}>${o.done ? ICONS.check : ''}</button>
      <div class="t ${o.done ? 'done' : ''}">${esc(o.text || o.place?.label || 'Obiettivo')}${o.place ? `<small>${esc(o.place.label)}${rp ? ' · ' + fmtDist(haversine(rp, o.place)) : ''}</small>` : ''}</div>
      ${o.place ? `<button class="go" data-act="flyTo" data-lat="${o.place.lat}" data-lng="${o.place.lng}" data-mid="${m.id}">${ICONS.pin}</button><button class="go" data-act="nav" data-lat="${o.place.lat}" data-lng="${o.place.lng}">${ICONS.nav}</button>` : ''}
    </div>`).join('') : '<div class="muted">Nessun obiettivo specifico.</div>'}</div>
    ${m.status !== 'attiva' && m.completedAt ? `<div class="note">${m.status === 'completata' ? 'Completata' : 'Chiusa'} ${fmtWhen(m.completedAt)}</div>` : ''}
    <div style="height:14px"></div>
    ${mineToDo ? `<button class="btn primary" data-act="complete" data-id="${m.id}">${ICONS.check} Missione compiuta</button>` : ''}
    <div class="btns">
      ${nextPlace ? `<button class="btn ghost" data-act="flyTo" data-lat="${nextPlace.lat}" data-lng="${nextPlace.lng}" data-mid="${m.id}">${ICONS.pin} Mappa</button>
      <button class="btn ghost" data-act="nav" data-lat="${nextPlace.lat}" data-lng="${nextPlace.lng}">${ICONS.nav} Naviga</button>` : ''}
    </div>
    <div class="btns">
      ${mineCreated && m.status === 'attiva' ? `<button class="btn ghost" data-act="editMission" data-id="${m.id}">${ICONS.edit} Modifica</button><button class="btn danger" data-act="cancelMission" data-id="${m.id}">Annulla</button>` : ''}
      ${mineToDo && !mineCreated ? `<button class="btn danger" data-act="cancelMission" data-id="${m.id}">Rifiuta missione</button>` : ''}
      ${mineCreated && m.status !== 'attiva' ? `<button class="btn danger" data-act="deleteMission" data-id="${m.id}">${ICONS.trash} Elimina</button>` : ''}
    </div>`;
}

const TEMPLATES = [
  { k: 'Pacco', type: 'pacco', subtitle: 'È arrivato un pacco', title: 'Ritira il pacco', obj: 'Ritira il mio pacco', details: 'Vai al punto di ritiro e prendilo senza fare storie', cat: 'tabacchi', reward: 500, hearts: 3 },
  { k: 'Spesa', type: 'spesa', subtitle: 'Il frigo piange', title: 'Fai la spesa', obj: 'Compra: latte, pane, frutta', cat: 'supermercato', reward: 1000, hearts: 2 },
  { k: 'Farmacia', type: 'farmacia', subtitle: 'Emergenza farmacia', title: 'Passa in farmacia', obj: 'Compra le medicine', cat: 'farmacia', reward: 500, hearts: 2, urgency: 'urgente' },
  { k: 'Pannolini', type: 'bimba', subtitle: 'Scorte in esaurimento', title: 'Compra i pannolini', obj: 'Pannolini taglia giusta + salviette', cat: 'supermercato', reward: 800, hearts: 3, urgency: 'pericolo' },
  { k: 'Bucato', type: 'vestiti', subtitle: 'Lavatrice finita', title: 'Ritira il bucato', obj: 'Stendi i panni', details: 'Ti pregoooo', home: true, reward: 300, hearts: 2 },
  { k: 'Mobili', type: 'casa', subtitle: 'Nuovo arrivo', title: 'Monta i mobili', obj: 'Questo appartamento non si arreda da solo', home: true, reward: 5000, hearts: 2 },
  { k: 'Cena', type: 'cibo', subtitle: 'Stasera non si cucina', title: 'Prendi la cena', obj: 'Pizza per due', reward: 700, hearts: 1 },
  { k: 'Posta', type: 'posta', subtitle: 'Raccomandata', title: 'Vai alla posta', obj: 'Ritira la raccomandata', cat: 'posta', reward: 1500, hearts: 3 },
];

function newDraft() {
  return {
    subtitle: '', title: '', details: '', type: 'cuore', reward: 500, hearts: 1, urgency: 'normale',
    assignee: partner().id, due: null, objectives: [{ id: rid(), text: '', place: null }],
  };
}

function viewMissionForm() {
  const d = ui.draft;
  const pm = partner(), mm = me();
  return `
    ${headRow()}
    <button class="crumb" data-act="backList">${ICONS.back} Missioni</button>
    <div class="eyebrow">Missione</div>
    <div class="h1">${ui.editId ? 'Modifica missione' : 'Nuova missione'}</div>
    ${ui.editId ? '' : `<div class="label">Modelli rapidi</div><div class="chips">${TEMPLATES.map((t, i) => `<button class="chip" data-act="template" data-i="${i}">${icon(t.type)}${t.k}</button>`).join('')}</div>`}
    <div class="row">
      <div style="flex:1.5"><div class="label">Nome missione</div><input class="input" data-bind="draft.subtitle" data-after="preview" value="${esc(d.subtitle)}" placeholder="È arrivato un pacco"></div>
      <div><div class="label">Per</div><select class="select" data-bind="draft.assignee" data-after="preview">
        <option value="${pm.id}" ${d.assignee === pm.id ? 'selected' : ''}>${esc(pm.name)}</option>
        <option value="${mm.id}" ${d.assignee === mm.id ? 'selected' : ''}>Me (${esc(mm.name)})</option></select></div>
    </div>
    <div class="label">Titolo</div>
    <input class="input" data-bind="draft.title" data-after="preview" value="${esc(d.title)}" placeholder="Ritira il pacco">
    <div class="label">Missione / Obiettivo</div>
    <input class="input" data-bind="draft.objectives.0.text" data-after="preview" value="${esc(d.objectives[0]?.text)}" placeholder="Ritira il mio ordine Vinted">
    <div class="label">Dettagli <small>opzionale</small></div>
    <textarea class="textarea" data-bind="draft.details" data-after="preview" placeholder="Vai al punto di ritiro e prendilo senza fare storie">${esc(d.details)}</textarea>
    <div class="label">Tipo</div>
    <div class="seg icons">${MISSION_TYPES.map(([k, l]) => `<button class="${d.type === k ? 'on' : ''}" data-act="seg" data-path="draft.type" data-val="${k}" data-after="preview" title="${l}">${icon(k)}</button>`).join('')}</div>
    <div class="label">Ricompensa</div>
    ${seg('draft.reward', [[0, '$0'], [100, '$100'], [500, '$500'], [1000, '$1K'], [5000, '$5K'], [10000, '$10K']], d.reward, 'preview')}
    <div style="height:6px"></div>
    <input class="input" type="number" inputmode="numeric" min="0" step="50" data-bind="draft.reward" data-num="1" data-after="preview" value="${d.reward}" placeholder="Importo personalizzato">
    <div class="label">Apprezzamento</div>
    ${seg('draft.hearts', [[1, '<span class="hearts">♥</span>'], [2, '<span class="hearts">♥♥</span>'], [3, '<span class="hearts">♥♥♥</span>']], d.hearts, 'preview')}
    <div class="label">Livello di urgenza</div>
    ${seg('draft.urgency', [['normale', 'Normale'], ['urgente', 'Urgente'], ['pericolo', 'Pericolo']], d.urgency, 'preview')}
    <div class="label">Scadenza <small>opzionale</small></div>
    <input class="input" type="datetime-local" data-bind="draft.dueStr" data-after="preview" value="${d.due ? toLocalInput(d.due) : ''}">
    <div class="label">Posizione</div>
    ${placePicker('obj:' + d.objectives[0].id)}
    ${d.objectives.slice(1).map((o, i) => `<div class="obj">
      <button class="x" data-act="delObj" data-oid="${o.id}">${ICONS.close}</button>
      <div class="label" style="margin-top:0">Obiettivo ${i + 2}</div>
      <input class="input" data-bind="draft.objectives.${i + 1}.text" data-after="preview" value="${esc(o.text)}" placeholder="Cosa fare">
      <div style="height:6px"></div>
      ${placePicker('obj:' + o.id, 'Dove (opzionale)')}
    </div>`).join('')}
    <div style="height:10px"></div>
    <button class="btn" data-act="addObj">${ICONS.plus} Aggiungi obiettivo</button>
    <div class="label">Anteprima</div>
    <div id="preview">${previewHtml()}</div>
    <div class="stick"><button class="btn primary" data-act="saveMission">${ICONS.share} ${ui.editId ? 'Salva modifiche' : 'Condividi missione'}</button></div>`;
}
function draftAsMission() {
  const d = ui.draft;
  return { ...d, id: 'draft', title: d.title || 'Titolo missione', createdBy: S.me, status: 'attiva', seen: true, objectives: d.objectives, createdAt: Date.now() };
}
const previewHtml = () => missionCard(draftAsMission(), { preview: true });
function updatePreview() {
  const d = ui.draft; if (!d) return;
  if (d.dueStr !== undefined) { d.due = fromLocalInput(d.dueStr); }
  const p = $('#preview'); if (p) p.innerHTML = previewHtml();
  syncMarkers();
  draftPopup();
}
// su desktop l'anteprima appare anche sulla mappa, come nel gioco
let dPopup = null;
function draftPopup() {
  const pl = ui.draft?.objectives.find(o => o.place)?.place;
  if (!pl || innerWidth < 900 || ui.tab !== 'missioni' || ui.view !== 'form') { dPopup?.remove(); dPopup = null; return; }
  const html = `<div class="popcard">${previewHtml()}</div>`;
  if (!dPopup) dPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: [24, -30], anchor: 'left', maxWidth: '320px' }).addTo(map);
  dPopup.setLngLat([pl.lng, pl.lat]).setHTML(html);
}

// =====================================================================  viste: CALENDARIO
function viewCalendar() {
  const c = ui.cal;
  if (!c.month) { const d = new Date(); c.month = new Date(d.getFullYear(), d.getMonth(), 1).getTime(); }
  const m0 = new Date(c.month);
  const first = new Date(m0); const offset = (first.getDay() + 6) % 7; first.setDate(1 - offset);
  const items = calItems();
  const byDay = {};
  for (const e of items) (byDay[dayKey(e.start)] ||= []).push(e);
  const cells = [];
  const total = Math.ceil((offset + new Date(m0.getFullYear(), m0.getMonth() + 1, 0).getDate()) / 7) * 7;
  for (let i = 0; i < total; i++) {
    const d = new Date(first); d.setDate(first.getDate() + i);
    const k = dayKey(d);
    const n = (byDay[k] || []).length;
    cells.push(`<button class="${d.getMonth() !== m0.getMonth() ? 'out' : ''} ${k === dayKey(Date.now()) ? 'today' : ''} ${k === c.sel ? 'sel' : ''}" data-act="calSel" data-k="${k}">${d.getDate()}${n ? `<span class="dots">${'<i></i>'.repeat(Math.min(n, 3))}</span>` : ''}</button>`);
  }
  const dayEvents = (byDay[c.sel] || []).sort((a, b) => a.start - b.start);
  const upcoming = items.filter(e => e.start >= startOfDay(Date.now())).sort((a, b) => a.start - b.start).slice(0, 8);
  const selTs = new Date(c.sel + 'T12:00').getTime();
  return `
    ${headRow()}
    <div class="eyebrow">Agenda di famiglia</div>
    <div class="calhead"><button data-act="calMove" data-d="-1">${ICONS.back}</button><div class="h2">${MESI[m0.getMonth()]} ${m0.getFullYear()}</div><button data-act="calMove" data-d="1" style="transform:scaleX(-1)">${ICONS.back}</button></div>
    <div class="cal">${['L', 'M', 'M', 'G', 'V', 'S', 'D'].map(x => `<div class="dow">${x}</div>`).join('')}${cells.join('')}</div>
    <div class="h2">${fmtDay(selTs)}</div>
    ${dayEvents.length ? dayEvents.map(eventRow).join('') : '<div class="muted">Nessun appuntamento.</div>'}
    <div class="h2">Prossimi</div>
    ${upcoming.length ? upcoming.map(e => eventRow(e, true)).join('') : '<div class="muted">Niente in programma.</div>'}
    <div class="h2">Calendari iPhone</div>
    <div class="list">${S.calendars.map(c => `<div class="li"><span class="ic" style="color:${esc(c.color)}">${ICONS.cal}</span><div class="t"><b>${esc(c.name)}</b>
      <small>${c.lastError ? `<span class="neg">Errore: ${esc(c.lastError)}</span>` : `${c.count || 0} eventi · aggiornato ${c.lastSync ? ago(c.lastSync) : '—'}`}</small></div>
      <button class="del" data-act="delCalendar" data-id="${c.id}">${ICONS.trash}</button></div>`).join('') || '<div class="muted" style="padding:6px 0">Collega il vostro calendario condiviso di iPhone per vederne gli eventi qui.</div>'}</div>
    <div class="btns">
      <button class="btn ghost sm" data-act="sheet" data-type="calendar">${ICONS.plus} Collega calendario</button>
      ${S.calendars.length ? `<button class="btn ghost sm" data-act="syncCalendars">Aggiorna</button>` : ''}
    </div>
    <button class="btn ghost sm" style="width:100%;margin-top:8px" data-act="sheet" data-type="icsfeed">${ICONS.share} Appuntamenti dell'app nel Calendario iPhone</button>
    <div class="stick"><button class="btn primary" data-act="newEvent">${ICONS.plus} Nuovo appuntamento</button></div>`;
}
const CATEG = { generale: 'Generale', medico: 'Medico', bimba: 'Bimba', lavoro: 'Lavoro', casa: 'Casa', svago: 'Svago' };
const CATCOL = { generale: '#f27ebd', medico: '#ff5a6e', bimba: '#ffd166', lavoro: '#7ad3f0', casa: '#5fdc8a', svago: '#b48cff' };
function calItems() {
  const ext = [];
  ui.extMap = {};
  for (const e of S.extEvents || []) {
    const cal = S.calendars.find(c => c.id === e.cal) || {};
    const base = { ...e, ext: true, color: cal.color, calName: cal.name };
    if (e.allDay) {
      let d = new Date(e.date + 'T00:00');
      const end = e.endDate ? new Date(e.endDate + 'T00:00') : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
      let n = 0;
      do { const it = { ...base, start: d.getTime(), id: e.id + ':' + n }; ext.push(it); ui.extMap[it.id] = it; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); n++; } while (d < end && n < 60);
    } else { ext.push(base); ui.extMap[base.id] = base; }
  }
  return [...S.events, ...ext];
}
function eventRow(e, withDay) {
  if (e.ext) return `<div class="ev" style="border-left-color:${esc(e.color || '#7ad3f0')}" data-act="extEvent" data-id="${esc(e.id)}">
    <div class="tm">${e.allDay ? 'Tutto<br>il dì' : fmtTime(e.start)}</div>
    <div class="t"><b>${esc(e.title)}</b><small>${withDay ? fmtDay(e.start) + ' · ' : ''}${esc(e.calName || 'iPhone')}${e.location ? ' · ' + esc(e.location.split('\n')[0]) : ''}</small></div>
    <span class="tag grey">iPhone</span></div>`;
  const who = e.who === 'entrambi' ? 'Entrambi' : user(e.who).name;
  return `<div class="ev" style="border-left-color:${CATCOL[e.category] || 'var(--pink)'}" data-act="editEvent" data-id="${e.id}">
    <div class="tm">${e.allDay ? 'Tutto<br>il dì' : fmtTime(e.start)}</div>
    <div class="t"><b>${esc(e.title)}</b><small>${withDay ? fmtDay(e.start) + ' · ' : ''}${esc(who)} · ${CATEG[e.category] || ''}${e.place ? ' · ' + esc(e.place.label) : ''}</small></div>
    ${e.place ? `<button class="go" data-act="flyTo" data-lat="${e.place.lat}" data-lng="${e.place.lng}" style="color:var(--pink)">${ICONS.pin}</button>` : ''}
  </div>`;
}

// =====================================================================  viste: BIMBA
function viewBaby() {
  const n = S.settings.babyName;
  const now = Date.now();
  const lastFeed = S.feeds[0];
  const today = S.feeds.filter(f => f.ts >= startOfDay(now));
  const todayMl = today.reduce((s, f) => s + (f.unit === 'ml' ? f.amount : 0), 0);
  const lastDiaper = S.diapers[0];
  const sleeps = S.sleeps || [];
  const sl = sleeps[0], sleeping = sl && !sl.end;
  const t0 = startOfDay(now);
  const sleptToday = sleeps.filter(x => (x.end || now) > t0).reduce((a, x) => a + (x.end || now) - Math.max(x.ts, t0), 0);
  const napsToday = sleeps.filter(x => x.ts >= t0).length;
  const fh = lastFeed ? (now - lastFeed.ts) / 3600000 : null;
  const feedCls = fh == null ? '' : fh < 2.5 ? 'ok' : fh < 3.5 ? 'warn' : 'bad';
  const medRows = S.medTypes.map(mt => {
    const last = S.meds.find(x => x.medId === mt.id || (!x.medId && x.name === mt.name));
    const next = last && mt.intervalH ? last.ts + mt.intervalH * 3600000 : null;
    const wait = next && next > now;
    const count24 = S.meds.filter(x => (x.medId === mt.id || x.name === mt.name) && x.ts > now - 86400000).length;
    return `<div class="medrow ${wait ? 'wait' : ''}"><div class="t"><b>${esc(mt.name)}</b>
      <small>${last ? `Ultima: ${fmtWhen(last.ts)} (${ago(last.ts)})${last.dose ? ` · ${esc(last.dose)} ${esc(last.unit)}` : ''}` : 'Mai somministrata'}</small>
      <small>${wait ? `Prossima dose dalle <b style="font-size:12px;color:var(--yellow)">${fmtTime(next)}</b> (${until(next)})` : mt.intervalH ? 'Si può dare' : ''}${count24 ? ` · ${count24} nelle ultime 24h` : ''}</small></div>
      <button class="btn sm ${wait ? 'ghost' : 'primary'}" style="width:auto" data-act="sheet" data-type="med" data-med="${mt.id}">Dai</button></div>`;
  }).join('');
  return `
    ${headRow()}
    <div class="eyebrow">Diario di bordo</div>
    <div class="h1">${esc(n)}</div>
    <div class="tiles">
      <div class="tile ${feedCls}"><div class="k">Ultimo pasto</div><div class="v">${lastFeed ? ago(lastFeed.ts) : '—'}</div>
        <div class="s">${lastFeed ? `${fmtTime(lastFeed.ts)} · ${feedDesc(lastFeed)}` : 'Nessun pasto registrato'}</div></div>
      <div class="tile"><div class="k">Oggi</div><div class="v">${today.length} ${today.length === 1 ? "pasto" : "pasti"}</div><div class="s">${todayMl ? `${todayMl} ml in totale` : '&nbsp;'}</div></div>
      <div class="tile sleep ${sleeping ? 'on' : ''}" ${sleeping ? `data-act="editSleep" data-id="${sl.id}"` : ''}><div class="k">${sleeping ? 'Sta dormendo' : 'Sveglia da'}</div>
        <div class="v">${sl ? dur(now - (sleeping ? sl.ts : sl.end)) : '—'}</div>
        <div class="s">${!sl ? 'Nessun pisolino' : sleeping ? `Dalle ${fmtTime(sl.ts)} ✎` : `Ultimo: ${dur(sl.end - sl.ts)}`}${sleptToday ? ` · oggi ${dur(sleptToday)}` : ''}</div></div>
      <div class="tile"><div class="k">Ultimo pannolino</div><div class="v">${lastDiaper ? ago(lastDiaper.ts) : '—'}</div>
        <div class="s">${lastDiaper ? `${fmtTime(lastDiaper.ts)} · ${esc(lastDiaper.kind)}` : 'Nessun cambio registrato'}</div></div>
    </div>
    <div class="quick">
      ${sleeping ? `<button class="on" data-act="sleepEnd">${ICONS.sun}Sveglia</button>` : `<button data-act="sheet" data-type="sleep">${ICONS.moon}Nanna</button>`}
      <button data-act="sheet" data-type="feed">${ICONS.bimba}Pasto</button>
      <button data-act="sheet" data-type="med">${ICONS.pill}Medicina</button>
      <button data-act="sheet" data-type="diaper">${ICONS.drop}Pannolino</button>
    </div>
    <div class="h2">Medicine</div>
    ${medRows || '<div class="muted">Nessuna medicina configurata.</div>'}
    <button class="btn ghost sm" style="width:100%;margin-top:6px" data-act="sheet" data-type="medtype">${ICONS.plus} Aggiungi / gestisci medicine</button>
    <button class="fold ${ui.logOpen ? 'open' : ''}" data-act="toggleLog" style="margin-top:22px">
      <span class="fold-ic">${ICONS.clock}</span>
      <span class="fold-t"><b>Registro</b><small>${logSummary()}</small></span>
      <span class="fold-ch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
    </button>
    ${ui.logOpen ? `<div class="fold-body">${babyLog()}</div>` : ''}
    <button class="fold ${ui.cmpOpen ? 'open' : ''}" data-act="toggleCmp" style="margin-top:8px">
      <span class="fold-ic">${ICONS.cal}</span>
      <span class="fold-t"><b>Confronta giorni</b><small>Sonno, pasti, pannolini, medicine</small></span>
      <span class="fold-ch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
    </button>
    ${ui.cmpOpen ? `<div class="fold-body">${compareView()}</div>` : ''}
    <button class="fold ${ui.qaOpen ? 'open' : ''}" data-act="toggleQa" style="margin-top:8px">
      <span class="fold-ic">${ICONS.bell}</span>
      <span class="fold-t"><b>Pulsanti rapidi iPhone</b><small>Widget, schermata di blocco, Siri</small></span>
      <span class="fold-ch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
    </button>
    ${ui.qaOpen ? `<div class="fold-body">${quickSection()}</div>` : ''}`;
}
// avvia un pisolino in corso, anche con un inizio nel passato (la fine si registra al risveglio)
async function startSleep(ts) {
  const prev = (S.sleeps || []).find(x => x.end);
  if (prev && ts < prev.end - 60000) return toast('ORARIO NON VALIDO', `Il pisolino precedente è finito alle ${fmtTime(prev.end)}`, 'err');
  await api('POST', '/api/baby/sleeps', { ts });
  toast('BUONA NANNA', `Dorme dalle ${fmtTime(ts)}${prev ? ` · era rimasta sveglia ${dur(Math.max(0, ts - prev.end))}` : ''}`);
  if (ui.sheet) closeSheet(); await refresh(); renderPanel(true);
}
function quickUrl(params) { return `${location.origin}/api/quick?k=${S.shortcutKey}&${new URLSearchParams(params)}`; }
function quickSection() {
  const q = ui.qa = ui.qa || { ml: S.feeds.find(f => f.kind === 'biberon' && f.amount)?.amount || 120, lato: 'sx', tipo: 'pipì' };
  const n = S.settings.babyName;
  const row = (title, sub, params, extra = '') => `<div class="card" style="margin-top:6px"><div style="display:flex;align-items:center;gap:10px">
      <div style="flex:1"><b class="kbd" style="font-size:17px;text-transform:uppercase">${title}</b><small class="muted" style="display:block;font-size:12px">${sub}</small></div>
      <button class="btn sm primary" data-act="copyQuick" data-p="${esc(JSON.stringify(params))}" data-name="${esc(title)}">Copia link</button></div>${extra}</div>`;
  return `<div class="note" style="margin-top:0">Registra con un tocco <b>senza aprire l'app</b>: dal widget nella schermata Home, dai pulsanti della schermata di blocco, dal tasto Azione o chiedendo a Siri. Si prepara una volta sola con l'app <b>Comandi</b>.</div>
    <button class="btn ghost sm" style="width:100%;margin-top:10px" data-act="toggleQaHow">${ui.qaHow ? 'Nascondi istruzioni' : 'Come si configura'}</button>
    ${ui.qaHow ? `<div class="card" style="font-size:13px;line-height:1.55">
      <b class="kbd">1.</b> Tocca <b>Copia link</b> sul pulsante che vuoi qui sotto.<br>
      <b class="kbd">2.</b> Apri <b>Comandi</b> › <b>+</b> › <b>Aggiungi azione</b> › cerca <b>Ottieni contenuto dell'URL</b> › tocca "URL" e <b>incolla</b>.<br>
      <b class="kbd">3.</b> Aggiungi l'azione <b>Mostra notifica</b> (lascia "Contenuto dell'URL"): ti confermerà cosa è stato registrato. Per "Stato" puoi usare anche <b>Pronuncia testo</b>, così Siri te lo legge.<br>
      <b class="kbd">4.</b> In alto tocca il nome e rinominalo (es. <i>Latte 120</i>), scegli icona e colore. Fine.<br>
      <b class="kbd">Dove metterlo:</b><br>
      • <b>Widget Home</b>: tieni premuto sulla Home › <b>Modifica</b> › <b>Aggiungi widget</b> › <b>Comandi</b> (fino a 8 pulsanti).<br>
      • <b>Schermata di blocco</b> (iOS 18): tieni premuto sul blocco › <b>Personalizza</b> › tocca i pulsanti in basso › <b>Comandi</b>.<br>
      • <b>Centro di Controllo</b> (iOS 18): <b>+</b> › <b>Aggiungi controllo</b> › <b>Comandi</b>.<br>
      • <b>Siri</b>: "Ehi Siri, Latte 120".<br>
      • <b>Tocca il retro</b>: Impostazioni › Accessibilità › Tocco › Tocca il retro.<br>
      <span class="muted">Ogni registrazione avvisa anche l'altro genitore. Un secondo tocco entro 2 minuti viene ignorato, per evitare doppioni.</span></div>` : ''}
    ${row('Latte ' + q.ml + ' ml', 'Biberon', { a: 'latte', ml: q.ml }, `<div style="height:8px"></div>${seg('qa.ml', [60, 90, 120, 150, 180, 210].map(v => [v, v]), q.ml)}`)}
    ${row('Seno ' + (q.lato === 'sx' ? 'sinistro' : q.lato === 'dx' ? 'destro' : 'entrambi'), 'Allattamento', { a: 'seno', lato: q.lato }, `<div style="height:8px"></div>${seg('qa.lato', [['sx', 'Sx'], ['dx', 'Dx'], ['entrambi', 'Entrambi']], q.lato)}`)}
    ${S.medTypes.map(mt => row(esc(mt.name), `${mt.dose ? `${esc(mt.dose)} ${esc(mt.unit)} · ` : ''}${mt.intervalH ? `avvisa se prima di ${mt.intervalH} h` : 'medicina'}`, { a: 'med', med: mt.id })).join('')}
    ${row('Pannolino ' + q.tipo, 'Cambio', { a: 'pannolino', tipo: q.tipo }, `<div style="height:8px"></div>${seg('qa.tipo', [['pipì', 'Pipì'], ['cacca', 'Cacca'], ['entrambi', 'Entrambi']], q.tipo)}`)}
    ${row('Nanna / Sveglia', 'Un tocco avvia il pisolino, il successivo lo chiude', { a: 'nanna' })}
    ${row('Stato ' + esc(n), 'Ultimo pasto, medicine, pannolino, nanna', { a: 'stato' })}
    <div style="height:6px"></div><button class="btn ghost sm" style="width:100%" data-act="testQuick">Prova "Stato ${esc(n)}"</button>`;
}
function feedDesc(f) {
  if (f.kind === 'seno') return `seno${f.side ? ' ' + esc(f.side) : ''}${f.minutes ? ` · ${Number(f.minutes)} min` : ''}`;
  if (f.kind === 'pappa') return `pappa${f.food ? ': ' + esc(f.food) : ''}${f.amount ? ` · ${Number(f.amount)} ${esc(f.unit)}` : ''}`;
  return `${esc(f.kind)}${f.amount ? ` · ${Number(f.amount)} ${esc(f.unit)}` : ''}`;
}
function logSummary() {
  const t0 = startOfDay(Date.now());
  const n = [S.feeds, S.meds, S.diapers, S.sleeps || []].reduce((a, c) => a + c.filter(x => x.ts >= t0).length, 0);
  return n ? `${n} ${n === 1 ? 'voce' : 'voci'} oggi · pasti, medicine, pannolini, nanna` : 'Nessuna voce oggi';
}
// ------------------------------------------------ resoconto giornaliero e confronto tra giorni
const nextDay = d0 => { const d = new Date(d0); d.setDate(d.getDate() + 1); return d.getTime(); };
const daysAgo = n => { const d = new Date(startOfDay(Date.now())); d.setDate(d.getDate() - n); return d.getTime(); };
const hm = ms => { const m = Math.round(ms / 60000); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ' ' + String(m % 60).padStart(2, '0') : ''}`; };
const shortDay = t => new Date(t).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'numeric' }).replace(',', '');
// tutti i numeri di un giorno (il sonno a cavallo della mezzanotte è diviso tra i due giorni)
function dayStats(d0) {
  const d1 = nextDay(d0), inDay = x => x.ts >= d0 && x.ts < d1, now = Date.now();
  const feeds = S.feeds.filter(inDay), diapers = S.diapers.filter(inDay), meds = S.meds.filter(inDay), sleeps = S.sleeps || [];
  const sleep = sleeps.reduce((a, x) => a + Math.max(0, Math.min(x.end || now, d1) - Math.max(x.ts, d0)), 0);
  const naps = sleeps.filter(inDay).length;
  return {
    d0, sleep, naps, feeds: feeds.length, meds: meds.length, diapers: diapers.length,
    ml: feeds.reduce((a, f) => a + (f.unit === 'ml' ? Number(f.amount) || 0 : 0), 0),
    pee: diapers.filter(x => x.kind !== 'cacca').length, poo: diapers.filter(x => x.kind !== 'pipì').length,
    any: feeds.length + diapers.length + meds.length > 0 || sleep > 0,
  };
}
function daySummary(d0) {
  const s = dayStats(d0);
  const cell = (ic, v, sub) => `<div><span>${ICONS[ic]}</span><b>${v}</b><small>${sub}</small></div>`;
  return `<div class="daysum">
    ${cell('moon', s.sleep ? hm(s.sleep) : '0', s.naps ? `${s.naps} ${s.naps === 1 ? 'pisolino' : 'pisolini'}` : 'sonno')}
    ${cell('bimba', s.feeds, `${s.feeds === 1 ? 'pasto' : 'pasti'}${s.ml ? ` · ${s.ml} ml` : ''}`)}
    ${cell('drop', s.diapers, s.diapers ? `${s.pee} pipì · ${s.poo} cacca` : 'pannolini')}
    ${cell('pill', s.meds, s.meds === 1 ? 'medicina' : 'medicine')}
  </div>`;
}
const CMP_METRICS = [
  ['all', 'Tutto'], ['sleep', 'Sonno', hm], ['feeds', 'Pasti', String], ['ml', 'Latte', v => v + ' ml'], ['diapers', 'Pannolini', String], ['meds', 'Medicine', String],
];
function compareView() {
  const c = ui.cmp = ui.cmp || { range: '7', metric: 'all', days: [daysAgo(0), daysAgo(1)] };
  const first = Math.min(...[S.feeds, S.meds, S.diapers, S.sleeps || []].flatMap(a => a.length ? [a[a.length - 1].ts] : []));
  if (!Number.isFinite(first)) return '<div class="muted">Ancora nessun dato da confrontare.</div>';
  const known = [...Array(30).keys()].map(daysAgo).filter(d => d >= startOfDay(first));
  const days = c.range === 'pick' ? known.filter(d => c.days.includes(d)) : known.slice(0, Number(c.range));
  const rows = days.map(dayStats), today = daysAgo(0);
  // media dei giorni completi con dati (oggi è ancora in corso, quindi escluso)
  const full = rows.filter(r => r.any && r.d0 !== today);
  const avg = k => full.length ? full.reduce((a, r) => a + r[k], 0) / full.length : null;
  const num = v => String(Math.round(v * 10) / 10).replace('.', ',');
  const chips = (list, cur, act) => `<div class="chips">${list.map(([k, l]) => `<button class="chip ${String(cur) === String(k) ? 'on' : ''}" data-act="${act}" data-v="${k}">${l}</button>`).join('')}</div>`;
  const label = d => d === today ? 'Oggi' : shortDay(d);
  let body;
  if (!rows.length) body = '<div class="muted">Tocca i giorni che vuoi confrontare.</div>';
  else if (c.metric === 'all') {
    const tr = (name, r, fmt, cls = '') => `<tr class="${cls}"><th>${name}</th><td>${fmt(r.sleep, 'sleep')}</td><td>${fmt(r.feeds)}</td><td>${fmt(r.ml)}</td><td>${fmt(r.diapers)}</td><td>${fmt(r.meds)}</td></tr>`;
    const val = (v, k) => k === 'sleep' ? (v ? hm(v) : '0') : num(v);
    body = `<table class="cmp-t"><tr><th>Giorno</th><th>${ICONS.moon}<small>sonno</small></th><th>${ICONS.bimba}<small>pasti</small></th><th>${ICONS.bimba}<small>ml</small></th><th>${ICONS.drop}<small>pann.</small></th><th>${ICONS.pill}<small>medic.</small></th></tr>
      ${rows.map(r => r.any ? tr(label(r.d0), r, val, r.d0 === today ? 'now' : '') : `<tr><th>${label(r.d0)}</th><td colspan="5" class="none">nessun dato</td></tr>`).join('')}
      ${full.length > 1 ? tr('Media', { sleep: avg('sleep'), feeds: avg('feeds'), ml: Math.round(avg('ml')), diapers: avg('diapers'), meds: avg('meds') }, val, 'avg') : ''}</table>`;
  } else {
    const [k, , f] = CMP_METRICS.find(m => m[0] === c.metric), max = Math.max(1, ...rows.map(r => r[k]));
    body = `<div class="cmp-bars">${rows.map(r => `<div class="cmp-r ${r.d0 === today ? 'now' : ''}"><span>${label(r.d0)}</span><i><u style="width:${(r[k] / max * 100).toFixed(1)}%"></u></i><b>${r.any ? f(r[k]) : '—'}</b></div>`).join('')}</div>
      ${full.length > 1 ? `<div class="note">Media: <b>${k === 'sleep' ? hm(avg(k)) : num(k === 'ml' ? Math.round(avg(k)) : avg(k)) + (k === 'ml' ? ' ml' : '')}</b> al giorno</div>` : ''}`;
  }
  return `${chips([['7', '7 giorni'], ['14', '14 giorni'], ['30', '30 giorni'], ['pick', 'Scegli giorni']], c.range, 'cmpRange')}
    ${c.range === 'pick' ? `<div class="cmp-days">${known.map(d => `<button class="chip ${c.days.includes(d) ? 'on' : ''}" data-act="cmpDay" data-v="${d}">${label(d)}</button>`).join('')}</div>` : ''}
    ${chips(CMP_METRICS, c.metric, 'cmpMetric')}
    ${body}
    ${rows.some(r => r.d0 === today) ? '<div class="note">Oggi è ancora in corso e non entra nella media.</div>' : ''}`;
}
function babyLog() {
  const items = [
    ...S.feeds.map(x => ({ ...x, col: 'feeds', ic: 'bimba', t: 'Pasto · ' + feedDesc(x) })),
    ...S.meds.map(x => ({ ...x, col: 'meds', ic: 'pill', t: `${esc(x.name)}${x.dose ? ` · ${esc(x.dose)} ${esc(x.unit)}` : ''}` })),
    ...S.diapers.map(x => ({ ...x, col: 'diapers', ic: 'drop', t: 'Pannolino · ' + esc(x.kind) })),
    ...(S.sleeps || []).map((x, i, arr) => {
      const prev = arr.slice(i + 1).find(y => y.end);
      return { ...x, col: 'sleeps', ic: 'moon', edit: true,
        t: x.end ? `Pisolino · ${dur(x.end - x.ts)}` : `Pisolino in corso · ${dur(Date.now() - x.ts)}`,
        range: `${fmtTime(x.ts)}–${x.end ? fmtTime(x.end) : 'adesso'}`,
        extra: prev ? `sveglia prima: ${dur(x.ts - prev.end)}` : '' };
    }),
  ].filter(x => x.ts >= daysAgo(ui.logAll ? 29 : 2)).sort((a, b) => b.ts - a.ts);
  if (!items.length) return '<div class="muted">Ancora niente. Usa i pulsanti qui sopra.</div>';
  let out = '', lastDay = '';
  for (const it of items) {
    const dk = dayKey(it.ts);
    if (dk !== lastDay) { out += `<div class="dayhead">${fmtDay(it.ts)}</div>${daySummary(startOfDay(it.ts))}`; lastDay = dk; }
    out += `<div class="li" ${it.edit ? `data-act="editSleep" data-id="${it.id}"` : ''}><span class="ic">${ICONS[it.ic]}</span><div class="t"><b>${it.t}</b><small>${it.range || fmtTime(it.ts)} · ${esc(user(it.by).name)}${it.extra ? ' · ' + it.extra : ''}${it.notes ? ' · ' + esc(it.notes) : ''}</small></div>
      <button class="del" data-act="delBaby" data-col="${it.col}" data-id="${it.id}">${ICONS.trash}</button></div>`;
  }
  return `<div class="list">${out}</div>${ui.logAll ? '' : '<div style="height:8px"></div><button class="btn ghost sm" style="width:100%" data-act="logAll">Mostra ultimi 30 giorni</button>'}`;
}

// =====================================================================  viste: ARCHIVIO (cifrato end-to-end)
const VS = {
  info: null, docs: null, folders: [], log: [], usage: null, vtoken: null, q: '', cur: '', sel: null, busy: '', err: '',
  lastAct: Date.now(), hiddenAt: 0, view: null, ixq: 0, ixRunning: false, sort: localStorage.getItem('vSort') || 'date',
};
const VAULT_IDLE = 5 * 60 * 1000;
const DOC_CATS = () => [
  ['bollette', 'Bollette', 'soldi'], ['buste', 'Buste paga', 'wallet'], ['preventivi', 'Preventivi', 'attrezzi'],
  ['casa', 'Casa', 'casa'], ['assicurazioni', 'Assicurazioni', 'shield'], ['auto', 'Auto', 'auto'],
  ['salute', 'Salute', 'farmacia'], ['fisco', 'Tasse e banca', 'bank'], ['bimba', S.settings.babyName || 'Bimba', 'bimba'],
  ['identita', 'Documenti personali', 'user'], ['altro', 'Altro', 'file'],
];
const catOf = k => DOC_CATS().find(c => c[0] === k) || DOC_CATS().at(-1);
const fmtSize = n => n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
const fmtDate = s => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${+d} ${MESI[+m - 1].slice(0, 3).toLowerCase()} ${y}`; };
const isoDay = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const todayStr = () => isoDay(Date.now());
const LOG_TXT = { setup: 'ha creato l’archivio', unlock: 'ha aperto l’archivio', fail: 'tentativo con frase errata', add: 'ha aggiunto', edit: 'ha modificato', delete: 'ha eliminato', open: 'ha visualizzato', pass: 'ha cambiato la frase segreta', rec: 'ha rigenerato il codice di recupero', device: 'ha attivato Face ID su', undevice: 'ha disattivato Face ID su un dispositivo', reset: 'ha azzerato l’archivio', trash: 'ha spostato nel cestino', restore: 'ha ripristinato dal cestino', resetreq: 'ha chiesto di azzerare l’archivio (tra 72 ore)', resetcancel: 'ha annullato l’azzeramento', folders: 'ha riorganizzato le cartelle', move: 'ha spostato o rinominato documenti' };
// tipi il cui testo si legge in sottofondo (OCR o contenuto di firme/pacchetti)
const OCRABLE = m => m.mime === 'application/pdf' || (m.mime || '').startsWith('image/') || /pkcs7/.test(m.mime || '') || /\.(p7m|pages|numbers|key)$/i.test(m.name || '');
// documenti già caricati e segnati "senza testo": un nuovo tentativo (una volta) con i lettori nuovi
const IX_RETRY = new Set(JSON.parse(localStorage.getItem('ixRetry2') || '[]'));

// ------------------------------------------------ cartelle (nomi e struttura cifrati)
const fById = id => VS.folders.find(f => f.id === id);
const subFolders = id => VS.folders.filter(f => (f.parent || '') === (id || '')).sort((a, b) => a.name.localeCompare(b.name, 'it', { numeric: true }));
const docsIn = id => (VS.docs || []).filter(d => (d.m.folder || '') === (id || '') || (d.m.folder && !fById(d.m.folder) && !id));
function folderPath(id) { const out = []; let f = fById(id), guard = 0; while (f && guard++ < 50) { out.unshift(f); f = fById(f.parent); } return out; }
const pathTxt = id => folderPath(id).map(f => f.name).join(' › ');
function descendants(id) { const out = []; const walk = p => { for (const f of VS.folders) if (f.parent === p) { out.push(f.id); walk(f.id); } }; walk(id); return out; }
function countIn(id) { const ids = new Set([id, ...descendants(id)]); return { docs: (VS.docs || []).filter(d => ids.has(d.m.folder)).length, folders: ids.size - 1 }; }

async function vaultApi(method, url, body, raw) {
  const r = await fetch(url, {
    method, headers: { Authorization: 'Bearer ' + token, 'X-Vault': VS.vtoken || '', ...(raw ? { 'Content-Type': 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {}) },
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 423) { lockVault('Sessione scaduta: archivio richiuso'); throw new Error('bloccato'); }
  if (!r.ok) { const j = await r.json().catch(() => ({})); const e = new Error(j.error || 'Errore'); toast('ERRORE', e.message, 'err'); throw e; }
  return url.includes('/blob/') && method === 'GET' ? new Uint8Array(await r.arrayBuffer()) : r.json();
}
const vaultBatch = b => vaultApi('POST', '/api/vault/batch', b);
async function vaultEnter() {
  try { VS.info = await api('GET', '/api/vault/info'); } catch { return; }
  if (VX.isOpen() && !VS.docs) await loadDocs();
  if (ui.tab === 'archivio') renderPanel(true);
}
async function loadDocs() {
  const r = await vaultApi('GET', '/api/vault/docs');
  const old = new Map((VS.docs || []).map(d => [d.id, d]));
  const out = [];
  for (const d of r.docs) {
    const prev = old.get(d.id);
    if (prev && prev.meta === d.meta && prev.ix === d.ix) { out.push({ ...prev, ...d, m: prev.m, text: prev.text }); continue; }
    try { out.push({ ...d, m: await VX.decMeta(d.meta, d.id) }); }
    catch { out.push({ ...d, m: { title: '⚠ Documento illeggibile', cat: 'altro' }, bad: true }); }
  }
  const folders = [];
  for (const f of r.folders || []) { try { folders.push({ id: f.id, by: f.by, ts: f.ts, ...(await VX.decFolder(f.meta, f.id)) }); } catch {} }
  const trash = [];
  for (const d of r.trash || []) { try { trash.push({ ...d, m: await VX.decMeta(d.meta, d.id) }); } catch { trash.push({ ...d, m: { title: '⚠ Documento illeggibile' }, bad: true }); } }
  const ftrash = [];
  for (const f of r.ftrash || []) { try { ftrash.push({ id: f.id, del: f.del, delBy: f.delBy, ...(await VX.decFolder(f.meta, f.id)) }); } catch {} }
  VS.docs = out; VS.folders = folders; VS.trash = trash; VS.ftrash = ftrash; VS.log = r.log; VS.usage = r.usage;
  if (VS.cur && !fById(VS.cur)) VS.cur = '';
  loadIndexes();
}
// testo dei documenti per la ricerca: decifrato in sottofondo, poi indicizza quelli che non l'hanno ancora
async function loadIndexes() {
  for (const d of VS.docs || []) {
    if (!VX.isOpen()) return;
    if (d.text === undefined && d.ix && d.ix !== '-') { try { d.text = await VX.decIndex(d.ix, d.id); } catch { d.text = ''; } }
  }
  runIndexQueue();
}
async function runIndexQueue() {
  if (VS.ixRunning) return;
  VS.ixRunning = true;
  try {
    for (;;) {
      if (!VX.isOpen()) break;
      const todo = (VS.docs || []).filter(d => (!d.ix || (d.ix === '-' && !IX_RETRY.has(d.id))) && !d.bad && (d.m.size || d.size) < 30 * 1048576);
      VS.ixq = todo.length; updateIxStatus();
      if (!todo.length) break;
      const d = todo[0];
      try {
        const bytes = await VX.decBytes(await vaultApi('GET', '/api/vault/blob/' + d.fileId), 'file:' + d.fileId);
        const text = await VX.extractText(bytes, d.m.mime || '', d.m.name || '', { ocrPages: 6 });
        const ix = text.trim() ? await VX.encIndex(text, d.id) : '-';
        await vaultApi('PATCH', '/api/vault/docs/' + d.id, { ix });
        d.ix = ix; d.text = text;
      } catch (e) { if (e.message === 'bloccato') break; d.ix = '-'; }
      IX_RETRY.add(d.id); localStorage.setItem('ixRetry2', JSON.stringify([...IX_RETRY].slice(-3000)));
    }
  } finally { VS.ixRunning = false; VS.ixq = 0; updateIxStatus(); }
}
function updateIxStatus() { const el = $('#vIx'); if (el) el.innerHTML = ixStatusHtml(); }
const ixStatusHtml = () => VS.ixq ? `<span class="spin"></span> Lettura del testo per la ricerca: ${VS.ixq} ${VS.ixq === 1 ? 'documento' : 'documenti'} in coda` : '';

function lockVault(msg) {
  const was = VX.isOpen();
  if (VS.vtoken) fetch('/api/vault/lock', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'X-Vault': VS.vtoken } }).catch(() => {});
  VX.closeMaster(); VS.vtoken = null; VS.docs = null; VS.folders = []; VS.trash = []; VS.ftrash = []; VS.trashView = false; VS.log = []; VS.sel = null; VS.q = ''; closeViewer();
  if (ui.sheet?.type?.startsWith('v') && ui.sheet.type !== 'vrec' && ui.sheet.type !== 'vreset') closeSheet();
  if (ui.tab === 'archivio') renderPanel(true);
  if (was && msg) toast('ARCHIVIO BLOCCATO', msg);
}
async function afterUnlock(kek, r) {
  await VX.setMaster(await VX.unwrap(kek, r.wrapped));
  VS.vtoken = r.vtoken; VS.lastAct = Date.now();
  await loadDocs();
}

function resetBanner() {
  const r = VS.info?.resetAt; if (!r) return '';
  return `<div class="card" style="border-color:#ff5c7a;margin-bottom:12px"><b style="color:#ff8fa3">${ICONS.bell} Azzeramento programmato</b>
    <div class="note" style="margin-top:6px">${esc(user(VS.info.resetBy).name || 'Qualcuno')} ha chiesto di eliminare tutto l'archivio. Avverrà il <b>${fmtWhen(r)}</b>. Se non siete stati voi, annullate e cambiate il PIN.</div>
    <button class="btn primary" style="margin-top:8px" data-act="vResetCancel">Annulla l'azzeramento</button></div>`;
}
function viewArchive() {
  const head = `${headRow()}<div class="eyebrow">Cassaforte di famiglia</div><div class="h1">Archivio</div>${resetBanner()}`;
  if (!VS.info) { setTimeout(vaultEnter); return head + '<div class="muted">Caricamento…</div>'; }
  if (!VS.info.setup) return head + `
    <div class="vhero">${ICONS.shield}<div><b>Bollette, buste paga, preventivi, assicurazioni…</b>
      <p>Tutto in un posto, cifrato <b>sul telefono</b> prima di partire: il server conserva solo dati illeggibili. Neanche chi gestisce il server o il database può aprirli.</p></div></div>
    <div class="list vfeat">
      <div class="li"><span class="ic">${ICONS.lock}</span><div class="t"><b>Frase segreta dell'archivio</b><small>Diversa dal PIN dell'app. La conoscete solo voi due.</small></div></div>
      <div class="li"><span class="ic">${ICONS.face}</span><div class="t"><b>Face ID</b><small>Dopo il primo accesso si apre con il viso (iOS 18+).</small></div></div>
      <div class="li"><span class="ic">${ICONS.camera}</span><div class="t"><b>Scanner vero</b><small>Raddrizza il foglio, lo pulisce e legge il testo: poi lo ritrovi cercando una parola.</small></div></div>
      <div class="li"><span class="ic">${ICONS.folder}</span><div class="t"><b>Cartelle libere</b><small>Crea, rinomina, sposta tutto come vuoi. Carica anche intere cartelle.</small></div></div>
    </div>
    <div style="height:14px"></div><button class="btn primary" data-act="vSetupOpen">${ICONS.shield} Crea l'archivio</button>`;
  if (!VX.isOpen()) {
    const dev = (VS.info.devices || []).find(d => d.id === localStorage.getItem('vaultDev'));
    const wait = VS.info.wait;
    return head + `
    <div class="vlock">
      <div class="vlock-ic">${ICONS.lock}</div>
      <div class="vlock-t">Archivio bloccato</div>
      <div class="muted" style="text-align:center;margin-bottom:14px">Inserisci la frase segreta per aprirlo.</div>
      ${dev ? `<button class="btn primary" data-act="vUnlockDev" ${VS.busy || wait ? 'disabled' : ''}>${ICONS.face} Sblocca con Face ID</button><div class="vor">oppure</div>` : ''}
      <input class="input" id="vPass" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Frase segreta" ${wait ? 'disabled' : ''}>
      ${VS.err ? `<div class="note" style="color:#ff8fa3">${esc(VS.err)}</div>` : ''}
      ${wait ? `<div class="note" style="color:var(--yellow)">Troppi tentativi sbagliati: riprova tra ${dur(wait * 1000)}.</div>` : ''}
      <div style="height:10px"></div>
      <button class="btn ${dev ? 'ghost' : 'primary'}" data-act="vUnlock" ${VS.busy || wait ? 'disabled' : ''}>${VS.busy || `${ICONS.unlock} Sblocca`}</button>
      <button class="btn ghost sm" style="width:100%;margin-top:14px" data-act="vRecOpen">Ho dimenticato la frase</button>
    </div>`;
  }
  const atRoot = !VS.cur;
  return head + `
    <div class="vtools">
      <label class="btn primary vbig">${ICONS.camera} Scansiona<input type="file" accept="image/*" capture="environment" id="vScanFirst" hidden></label>
      <button class="btn ghost vbig" data-act="vUploadOpen">${ICONS.upload} Carica</button>
      <button class="btn ghost vbig" data-act="vNewFolder">${ICONS.folderPlus} Cartella</button>
    </div>
    <div class="search" style="margin-top:12px">${ICONS.search}<input class="input" data-bind="vs.q" data-after="vsearch" value="${esc(VS.q)}" placeholder="Cerca in tutto l'archivio, anche nel testo…" autocomplete="off"></div>
    <div id="vIx" class="vix">${ixStatusHtml()}</div>
    <div id="vlist">${vlistHtml()}</div>
    ${VS.sel ? vaultSelBar() : ''}
    ${atRoot && !VS.q ? `<button class="fold ${ui.vSecOpen ? 'open' : ''}" data-act="vSecToggle" style="margin-top:22px">
      <span class="fold-ic">${ICONS.shield}</span>
      <span class="fold-t"><b>Sicurezza archivio</b><small>Face ID, frase, codice di recupero, accessi${VS.usage ? ` · ${fmtSize(VS.usage.used)} usati` : ''}</small></span>
      <span class="fold-ch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
    </button>
    ${ui.vSecOpen ? `<div class="fold-body">${vaultSecurity()}</div>` : ''}` : ''}
    <div style="height:10px"></div><button class="btn ghost" data-act="vLock">${ICONS.lock} Blocca ora</button>
    ${VS.sel ? '<div style="height:70px"></div>' : ''}`;
}
function trashHtml() {
  const T = VS.trash || [], F = VS.ftrash || [];
  const left = t => Math.max(0, 30 - Math.floor((Date.now() - t) / 86400000));
  return `<div class="vfhead"><button class="vback" data-act="vTrash" data-on="">${ICONS.back}</button><b>Cestino</b>${T.length || F.length ? '<button class="btn sm ghost" data-act="vTrashEmpty">Svuota</button>' : ''}</div>
    <div class="note" style="margin-top:0">Gli elementi eliminati restano qui 30 giorni, poi vengono cancellati per sempre.</div>
    ${!T.length && !F.length ? '<div class="empty"><div class="big">Cestino vuoto</div></div>' : `<div class="list">
    ${F.map(f => `<div class="li vrow"><span class="ic">${ICONS.folder}</span><div class="t"><b>${esc(f.name)}</b><small>cartella · eliminata da ${esc(user(f.delBy).name || '?')} ${fmtDay(f.del)} · ancora ${left(f.del)} gg</small></div>
      <button class="btn sm ghost" data-act="vRestore" data-kind="folder" data-id="${esc(f.id)}">Ripristina</button></div>`).join('')}
    ${T.map(d => `<div class="li vrow"><span class="ic">${ICONS.file}</span><div class="t"><b>${esc(d.m.title || 'Senza titolo')}</b><small>eliminato da ${esc(user(d.delBy).name || '?')} ${fmtDay(d.del)} · ancora ${left(d.del)} gg · ${fmtSize(d.m.size || d.size)}</small></div>
      <button class="btn sm ghost" data-act="vRestore" data-kind="doc" data-id="${esc(d.id)}">Ripristina</button><button class="vdots" data-act="vPurge" data-id="${esc(d.id)}">${ICONS.trash}</button></div>`).join('')}</div>`}`;
}
function vlistHtml() {
  if (VS.trashView) return trashHtml();
  if (VS.q.trim()) return vaultSearch();
  const docs = VS.docs || [], atRoot = !VS.cur, cur = fById(VS.cur);
  const soon = atRoot ? docs.filter(d => d.m.due && new Date(d.m.due) - Date.now() < 30 * 86400000) : [];
  const crumbs = `<div class="vcrumbs"><button data-act="vGo" data-id="" class="${atRoot ? 'on' : ''}">${ICONS.shield} Archivio</button>${folderPath(VS.cur).map(f => `<span>›</span><button data-act="vGo" data-id="${f.id}" class="${f.id === VS.cur ? 'on' : ''}">${esc(f.name)}</button>`).join('')}</div>`;
  return `
      ${soon.length ? `<div class="card vsoon"><b>${ICONS.bell} Scadenze</b>${soon.sort((a, b) => a.m.due.localeCompare(b.m.due)).slice(0, 4).map(d => `<div class="vsoon-r" data-act="vOpen" data-id="${d.id}"><span>${esc(d.m.title)}</span><span class="${new Date(d.m.due) < Date.now() ? 'neg' : ''}">${fmtDate(d.m.due)}</span></div>`).join('')}</div>` : ''}
      ${crumbs}
      ${cur ? `<div class="vfhead"><button class="vback" data-act="vGo" data-id="${cur.parent || ''}">${ICONS.back}</button><b>${esc(cur.name)}</b><button class="vdots" data-act="vMenu" data-kind="folder" data-id="${cur.id}">${ICONS.dots}</button></div>` : ''}
      <div class="vbar2">
        <div class="vsort">${[['date', 'Data'], ['name', 'Nome'], ['type', 'Tipo']].map(([k, l]) => `<button class="${VS.sort === k ? 'on' : ''}" data-act="vSort" data-s="${k}">${l}</button>`).join('')}</div>
        <button class="btn sm ${VS.sel ? 'primary' : 'ghost'}" data-act="vSelToggle">${VS.sel ? 'Fine' : 'Seleziona'}</button>
      </div>
      ${vaultList()}`;
}
function sortDocs(list) {
  const by = VS.sort;
  return list.sort((a, b) => by === 'name' ? (a.m.title || '').localeCompare(b.m.title || '', 'it', { numeric: true })
    : by === 'type' ? extOf(a.m).localeCompare(extOf(b.m)) || (a.m.title || '').localeCompare(b.m.title || '', 'it')
    : String(b.m.date || '').localeCompare(String(a.m.date || '')) || b.ts - a.ts);
}
function folderRow(f, opts = {}) {
  const c = countIn(f.id), on = VS.sel?.has('f:' + f.id);
  return `<div class="li vrow vfold ${on ? 'sel' : ''}" data-act="${VS.sel ? 'vSelItem' : 'vGo'}" data-id="${f.id}" data-kind="folder">
    ${VS.sel ? `<span class="vchk">${on ? ICONS.check : ''}</span>` : ''}<span class="ic">${ICONS.folder}</span>
    <div class="t"><b>${esc(f.name)}</b><small>${opts.path ? esc(pathTxt(f.parent) || 'Archivio') + ' · ' : ''}${c.docs} ${c.docs === 1 ? 'documento' : 'documenti'}${c.folders ? ` · ${c.folders} ${c.folders === 1 ? 'cartella' : 'cartelle'}` : ''}</small></div>
    ${VS.sel ? '' : `<button class="vdots" data-act="vMenu" data-kind="folder" data-id="${f.id}">${ICONS.dots}</button>`}</div>`;
}
function docRow(d, opts = {}) {
  const c = catOf(d.m.cat), late = d.m.due && new Date(d.m.due) < Date.now(), on = VS.sel?.has('d:' + d.id);
  return `<div class="li vrow vdoc ${on ? 'sel' : ''}" data-act="${VS.sel ? 'vSelItem' : 'vOpen'}" data-id="${d.id}" data-kind="doc">
    ${VS.sel ? `<span class="vchk">${on ? ICONS.check : ''}</span>` : ''}<span class="ic">${ICONS[c[2]]}</span>
    <div class="t"><b>${opts.hl ? hl(d.m.title || 'Senza titolo', opts.hl) : esc(d.m.title || 'Senza titolo')}</b>
      <small>${[opts.path ? (esc(pathTxt(d.m.folder)) || 'Archivio') : '', fmtDate(d.m.date), d.m.amount ? '€ ' + esc(d.m.amount) : '', fmtSize(d.m.size || d.size)].filter(Boolean).join(' · ')}</small>
      ${d.m.due ? `<small class="${late ? 'neg' : ''}">Scadenza ${fmtDate(d.m.due)}</small>` : ''}
      ${opts.snip ? `<small class="vsnip">${opts.snip}</small>` : ''}</div>
    <span class="vext">${esc(extOf(d.m))}</span>
    ${VS.sel ? '' : `<button class="vdots" data-act="vMenu" data-kind="doc" data-id="${d.id}">${ICONS.dots}</button>`}</div>`;
}
function vaultList() {
  const fs = subFolders(VS.cur), ds = sortDocs(docsIn(VS.cur));
  if (!fs.length && !ds.length) {
    if (!VS.cur && !VS.folders.length) return `<div class="empty"><div class="big">Archivio vuoto</div>Scansiona il primo documento, carica file o cartelle, oppure parti da qualche cartella pronta.</div>
      <button class="btn ghost" data-act="vSuggested">${ICONS.folderPlus} Crea cartelle consigliate</button>${trashRow((VS.trash || []).length + (VS.ftrash || []).length)}`;
    return `<div class="empty"><div class="big">Cartella vuota</div>Scansiona o carica qui, oppure sposta dentro dei documenti.</div>`;
  }
  const nt = (VS.trash || []).length + (VS.ftrash || []).length;
  return `<div class="list">${fs.map(f => folderRow(f)).join('')}${ds.map(d => docRow(d)).join('')}</div>${trashRow(nt)}`;
}
const trashRow = nt => !VS.cur && nt && !VS.sel ? `<div class="list" style="margin-top:10px"><div class="li vrow" data-act="vTrash" data-on="1"><span class="ic">${ICONS.trash}</span><div class="t"><b>Cestino</b><small>${nt} ${nt === 1 ? 'elemento' : 'elementi'} · recuperabili per 30 giorni</small></div></div></div>` : '';
const hl = (s, toks) => { let h = esc(s); for (const t of toks) if (t) h = h.replace(new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'ig'), '<mark>$1</mark>'); return h; };
function snippet(text, toks) {
  if (!text) return '';
  const n = VX.normTxt(text);
  let at = -1; for (const t of toks) { at = n.indexOf(t); if (at >= 0) break; }
  if (at < 0) return '';
  const a = Math.max(0, at - 50), b = Math.min(text.length, at + 90);
  return (a ? '…' : '') + hl(text.slice(a, b).replace(/\s+/g, ' '), toks) + (b < text.length ? '…' : '');
}
function vaultSearch() {
  const toks = VX.normTxt(VS.q).split(/\s+/).filter(Boolean);
  const hay = d => VX.normTxt([d.m.title, d.m.notes, d.m.amount, d.m.name, catOf(d.m.cat)[1], pathTxt(d.m.folder), d.text].join(' '));
  const ds = (VS.docs || []).filter(d => { const h = hay(d); return toks.every(t => h.includes(t)); });
  const fs = VS.folders.filter(f => toks.every(t => VX.normTxt(f.name).includes(t)));
  if (!ds.length && !fs.length) return `<div class="empty"><div class="big">Nessun risultato</div>Cerco in titoli, note, nomi delle cartelle e nel testo letto dai documenti.</div>`;
  return `<div class="dayhead">${ds.length + fs.length} risultati</div><div class="list">${fs.map(f => folderRow(f, { path: true })).join('')}${sortDocs(ds).map(d => docRow(d, { path: true, hl: toks, snip: snippet(d.text, toks) })).join('')}</div>`;
}
function vaultSelBar() {
  const n = VS.sel.size;
  return `<div class="vselbar"><span><b>${n}</b> ${n === 1 ? 'selezionato' : 'selezionati'}</span>
    <button data-act="vSelAll">Tutti</button><button data-act="vSelMove" ${n ? '' : 'disabled'}>${ICONS.folder} Sposta</button><button data-act="vSelDel" class="neg" ${n ? '' : 'disabled'}>${ICONS.trash}</button></div>`;
}
const extOf = m => (m.name?.includes('.') ? m.name.split('.').pop() : (m.mime || '').split('/').pop() || '').slice(0, 4).toUpperCase();
function vaultSecurity() {
  const devs = VS.info?.devices || [], here = devs.find(d => d.id === localStorage.getItem('vaultDev'));
  return `
    <div class="switch"><div class="t">Face ID su questo telefono<small>${here ? `Attivo dal ${fmtDay(here.created)}` : VX.passkeySupported() ? 'Apri l’archivio col viso invece di scrivere la frase' : 'Non disponibile su questo browser'}</small></div>
      ${here ? `<button class="btn sm ghost" data-act="vDevOff" data-id="${here.id}">Disattiva</button>` : VX.passkeySupported() ? `<button class="btn sm primary" data-act="vDevOn">Attiva</button>` : ''}</div>
    ${devs.filter(d => d !== here).map(d => `<div class="switch"><div class="t">${esc(d.name)}<small>Face ID attivato il ${fmtDay(d.created)}</small></div><button class="btn sm ghost" data-act="vDevOff" data-id="${d.id}">Rimuovi</button></div>`).join('')}
    <div class="btns"><button class="btn ghost sm" data-act="vPassOpen">Cambia frase</button><button class="btn ghost sm" data-act="vNewRec">Nuovo codice di recupero</button></div>
    ${VS.usage ? `<div class="label">Spazio</div><div class="vbar"><i style="width:${Math.min(100, VS.usage.used / VS.usage.cap * 100).toFixed(1)}%"></i></div><div class="note" style="margin-top:4px">${fmtSize(VS.usage.used)} di ${fmtSize(VS.usage.cap)} · ${(VS.docs || []).length} documenti · ${VS.folders.length} cartelle</div>` : ''}
    <div class="label">Ultimi accessi e modifiche</div>
    <div class="list vlog">${VS.log.slice(0, 25).map(l => {
      const doc = VS.docs?.find(d => d.id === l.d);
      return `<div class="li"><span class="ic ${l.a === 'fail' ? 'bad' : ''}">${ICONS[l.a === 'fail' ? 'close' : l.a === 'open' ? 'file' : 'clock']}</span><div class="t"><b>${esc(user(l.u).name)} ${LOG_TXT[l.a] || l.a}${doc ? ' · ' + esc(doc.m.title) : l.a === 'device' ? ' ' + esc(l.d) : l.a === 'delete' && l.d && !doc && / /.test(l.d) ? ' ' + esc(l.d) : ''}</b><small>${fmtWhen(l.ts)}${l.a === 'unlock' ? (l.d === 'dev' ? ' · Face ID' : l.d === 'rec' ? ' · codice di recupero' : ' · frase') : ''}</small></div></div>`;
    }).join('') || '<div class="muted">Nessun evento.</div>'}</div>
    <div class="note">I documenti, i nomi delle cartelle e il testo letto sono cifrati con AES-256 sul telefono. La chiave si ricava dalla frase segreta e non esce mai dal dispositivo: senza frase o codice di recupero nessuno può leggerli.</div>
    <button class="btn danger sm" style="width:100%;margin-top:12px" data-act="vResetOpen">Elimina l'intero archivio</button>`;
}

// ------------------------------------------------ operazioni su cartelle e documenti
async function createFolder(name, parent) {
  const id = VX.randHex(16), f = { name: name.trim().slice(0, 80), parent: parent || '' };
  await vaultBatch({ folders: [{ id, meta: await VX.encFolder(f, id) }] });
  VS.folders.push({ id, by: S.me, ts: Date.now(), ...f });
  return id;
}
async function saveFolder(f) { await vaultBatch({ folders: [{ id: f.id, meta: await VX.encFolder({ name: f.name, parent: f.parent || '' }, f.id) }] }); }
async function moveItems(items, target) {
  const folders = [], docs = [];
  for (const it of items) {
    if (it.kind === 'folder') {
      const f = fById(it.id); if (!f || f.id === target || descendants(f.id).includes(target)) continue;
      f.parent = target || ''; folders.push({ id: f.id, meta: await VX.encFolder({ name: f.name, parent: f.parent }, f.id) });
    } else {
      const d = VS.docs.find(x => x.id === it.id); if (!d) continue;
      d.m = { ...d.m, folder: target || '' }; docs.push({ id: d.id, meta: await VX.encMeta(d.m, d.id) });
    }
  }
  for (let i = 0; i < Math.max(folders.length, docs.length); i += 500) await vaultBatch({ folders: folders.slice(i, i + 500), docs: docs.slice(i, i + 500) });
  return folders.length + docs.length;
}
async function deleteItems(items, keepContent) {
  const delDocs = new Set(), delFolders = new Set(), moveUp = [];
  for (const it of items) {
    if (it.kind === 'doc') delDocs.add(it.id);
    else {
      const f = fById(it.id); if (!f) continue;
      delFolders.add(f.id);
      if (keepContent) { for (const sf of VS.folders) if (sf.parent === f.id) moveUp.push({ kind: 'folder', id: sf.id, to: f.parent || '' }); for (const d of VS.docs) if (d.m.folder === f.id) moveUp.push({ kind: 'doc', id: d.id, to: f.parent || '' }); }
      else { for (const id of descendants(f.id)) delFolders.add(id); for (const d of VS.docs) if (delFolders.has(d.m.folder)) delDocs.add(d.id); }
    }
  }
  const groups = {}; for (const m of moveUp) (groups[m.to] = groups[m.to] || []).push(m);
  for (const [to, list] of Object.entries(groups)) await moveItems(list, to);
  await vaultBatch({ delDocs: [...delDocs], delFolders: [...delFolders] });
  const freed = VS.docs.filter(d => delDocs.has(d.id)).reduce((a, d) => a + (d.size || 0), 0);
  VS.docs = VS.docs.filter(d => !delDocs.has(d.id)); VS.folders = VS.folders.filter(f => !delFolders.has(f.id));
  if (VS.cur && !fById(VS.cur)) VS.cur = '';
  void freed; loadDocs().then(() => renderPanel(true)).catch(() => {});
  return { docs: delDocs.size, folders: delFolders.size };
}

// ------------------------------------------------ visualizzatore
let viewerUrl = null; const viewerUrls = [];
function closeViewer() {
  const v = $('#viewer'); if (v) v.remove();
  if (viewerUrl) { URL.revokeObjectURL(viewerUrl); viewerUrl = null; }
  while (viewerUrls.length) URL.revokeObjectURL(viewerUrls.pop());
  VS.view = null;
}
async function openViewer(id, showText) {
  const d = VS.docs.find(x => x.id === id); if (!d) return;
  closeViewer();
  const el = document.createElement('div'); el.id = 'viewer';
  el.innerHTML = `<div class="vw-hd"><button data-act="vClose">${ICONS.back}</button><div class="vw-t"><b>${esc(d.m.title)}</b><small>${esc(pathTxt(d.m.folder) || 'Archivio')}${d.m.date ? ' · ' + fmtDate(d.m.date) : ''}</small></div>
      <div class="vw-tabs"><button class="on" data-act="vViewTab" data-t="doc">Documento</button><button data-act="vViewTab" data-t="txt">Testo</button></div></div>
    <div class="vw-body"><div class="vw-load">${ICONS.lock}<br>Decifratura…</div></div>
    <div class="vw-text" hidden></div>
    <div class="vw-info">
      ${d.m.amount ? `<div><span>Importo</span><b>€ ${esc(d.m.amount)}</b></div>` : ''}
      ${d.m.due ? `<div><span>Scadenza</span><b class="${new Date(d.m.due) < Date.now() ? 'neg' : ''}">${fmtDate(d.m.due)}</b></div>` : ''}
      <div><span>Tipo</span><b>${esc(catOf(d.m.cat)[1])}</b></div>
      <div><span>File</span><b>${esc(d.m.name || '')} · ${fmtSize(d.m.size || d.size)}</b></div>
      <div><span>Aggiunto</span><b>${esc(user(d.by).name)} · ${fmtDay(d.ts)}</b></div>
      ${d.m.notes ? `<p>${esc(d.m.notes)}</p>` : ''}
    </div>
    <div class="vw-ft">
      <button class="btn primary" data-act="vShare" data-id="${d.id}">${ICONS.share} Apri / Salva</button>
      <button class="btn ghost" data-act="vMoveOne" data-kind="doc" data-id="${d.id}">${ICONS.folder}</button>
      <button class="btn ghost" data-act="vMenu" data-kind="doc" data-id="${d.id}" data-inviewer="1">${ICONS.dots}</button>
    </div>`;
  document.body.appendChild(el);
  VS.view = { id };
  fillViewerText(d);
  if (showText) A.vViewTab({ t: 'txt' });
  try {
    if (d.m.fid && d.m.fid !== d.fileId) throw new Error('il file non corrisponde a questo documento (possibile manomissione)');
    const bytes = await VX.decBytes(await vaultApi('GET', '/api/vault/blob/' + d.fileId), 'file:' + d.fileId);
    if (VS.view?.id !== id) return;
    VS.view.bytes = bytes;
    const body = el.querySelector('.vw-body');
    const mime = d.m.mime || '', name = d.m.name || '';
    body.innerHTML = '';
    // anteprima dentro l'app: PDF, foto, Word (.docx e .doc), PDF firmati .p7m, RTF, OpenDocument, Excel, PowerPoint, Pages, email
    let r = { kind: '' };
    try { r = await DV.renderDoc(body, bytes, name, mime, { urls: viewerUrls }); }
    catch (e) { console.warn('anteprima', e); body.innerHTML = ''; r = { kind: '', err: e.message }; }
    if (VS.view?.id !== id) return;
    if (!r.kind) body.innerHTML = `<div class="vw-load"><span class="vext big">${esc(extOf(d.m))}</span><br>${r.err ? `Anteprima non riuscita (${esc(r.err)}).` : 'Anteprima non disponibile per questo tipo di file.'}<br>Tocca <b>Apri / Salva</b> per aprirlo con un'altra app.${d.text ? '<br>Il testo è nella scheda <b>Testo</b>.' : ''}</div>`;
    // testo non ancora letto: lo ricavo ora (e lo salvo cifrato per la ricerca)
    if (!d.text) {
      VS.view.reading = true; fillViewerText(d);
      const text = r.text?.trim() ? r.text : await VX.extractText(bytes, mime, name, { ocrPages: 6 }).catch(() => '');
      if (VS.view?.id === id) VS.view.reading = false;
      if (text?.trim()) {
        d.text = text;
        VX.encIndex(text, d.id).then(ix => vaultApi('PATCH', '/api/vault/docs/' + d.id, { ix }).then(() => { d.ix = ix; })).catch(() => {});
      }
      if (VS.view?.id === id) fillViewerText(d);
    }
  } catch (e) { if (e.message !== 'bloccato') el.querySelector('.vw-body').innerHTML = `<div class="vw-load">Impossibile decifrare il documento.</div>`; }
}
function fillViewerText(d) {
  const t = $('#viewer .vw-text'); if (!t) return;
  const toks = VX.normTxt(VS.q).split(/\s+/).filter(Boolean);
  t.innerHTML = d.text ? `<button class="btn ghost sm" data-act="vCopyText" style="float:right">Copia</button><div class="vw-txt">${toks.length ? hl(d.text, toks) : esc(d.text)}</div>`
    : `<div class="vw-load">${VS.view?.reading || (!d.ix && OCRABLE(d.m)) ? '<span class="spin"></span> Sto leggendo il testo…' : 'Nessun testo riconosciuto in questo documento.'}</div>`;
}

// ------------------------------------------------ caricamento
const MIME = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip', p7m: 'application/pkcs7-mime', eml: 'message/rfc822' };
const mimeOf = (name, type) => type || MIME[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
// salva un documento: cifra il file, lo invia, poi i dati (anch'essi cifrati) e l'eventuale testo
async function storeDoc({ bytes, name, mime, meta, text, onStep }) {
  const fileId = VX.randHex(16), id = VX.randHex(16);
  onStep?.('Cifratura…');
  const ct = await VX.encBytes(bytes, 'file:' + fileId);
  onStep?.(`Invio ${fmtSize(ct.length)}…`);
  await vaultApi('POST', '/api/vault/blob/' + fileId, ct, true);
  if (VS.usage) VS.usage.used += ct.length;
  const m = { title: name, cat: 'altro', date: todayStr(), amount: '', due: '', notes: '', folder: VS.cur || '', ...meta, name, mime, size: bytes.length, fid: fileId };
  if (text === undefined) text = await VX.extractText(bytes, mime, name, { ocrPages: 0 });
  const ix = text && text.trim() ? await VX.encIndex(text, id) : OCRABLE(m) ? undefined : '-';
  const doc = await vaultApi('POST', '/api/vault/docs', { id, fileId, meta: await VX.encMeta(m, id), ...(ix ? { ix } : {}) });
  VS.docs.unshift({ ...doc, m, text: text || undefined });
  return doc;
}
async function pickedFiles(files) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  if (files.length === 1 && !/\.zip$/i.test(files[0].name) && !files[0].webkitRelativePath) {
    const file = files[0];
    if (file.size > 38 * 1048576) return toast('FILE TROPPO GRANDE', 'Massimo 38 MB per documento', 'err');
    const bytes = new Uint8Array(await file.arrayBuffer()), mime = mimeOf(file.name, file.type);
    const folder = fById(VS.cur);
    return openSheet('vdoc', { bytes, name: file.name, mime, title: file.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '), cat: catForFolder(folder) || guessCat(file.name), date: isoDay(file.lastModified || Date.now()), amount: '', due: '', notes: '', folder: VS.cur || '' });
  }
  // più file, cartelle o ZIP: ricrea la struttura dentro la cartella attuale
  const items = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const entries = await VX.readZip(new Uint8Array(await f.arrayBuffer()));
      const tops = new Set(entries.map(e => e.path.split('/')[0])), single = tops.size === 1 && entries.every(e => e.path.includes('/'));
      for (const e of entries) items.push({ path: single ? e.path : f.name.replace(/\.zip$/i, '') + '/' + e.path, get: e.get, size: 0 });
    } else items.push({ path: f.webkitRelativePath || f._path || f.name, get: async () => new Uint8Array(await f.arrayBuffer()), size: f.size, mtime: f.lastModified, type: f.type });
  }
  await bulkUpload(items);
}
async function bulkUpload(items) {
  const base = VS.cur || '';
  const prog = { total: items.length, done: 0, skipped: 0, label: 'Preparo le cartelle…', stop: false };
  openSheet('vprog', prog);
  // cartelle: riusa quelle con lo stesso nome allo stesso livello
  const need = new Map(), newFolders = [];
  const folderFor = async dirs => {
    let parent = base;
    for (let i = 0; i < dirs.length; i++) {
      const key = parent + '/' + dirs[i];
      if (need.has(key)) { parent = need.get(key); continue; }
      const ex = VS.folders.find(f => (f.parent || '') === parent && f.name === dirs[i]);
      let id = ex?.id;
      if (!id) { id = VX.randHex(16); const f = { name: dirs[i].slice(0, 80), parent }; VS.folders.push({ id, by: S.me, ts: Date.now(), ...f }); newFolders.push({ id, meta: await VX.encFolder(f, id) }); }
      need.set(key, id); parent = id;
    }
    return parent;
  };
  for (const it of items) it.folder = await folderFor(it.path.split('/').slice(0, -1).filter(Boolean));
  if (newFolders.length) await vaultBatch({ folders: newFolders });
  for (const it of items) {
    if (prog.stop || !VX.isOpen()) break;
    const name = it.path.split('/').pop();
    prog.label = name; renderSheetIf('vprog');
    try {
      const bytes = await it.get();
      if (bytes.length > 38 * 1048576 || !bytes.length) { prog.skipped++; prog.done++; continue; }
      const parentName = fById(it.folder)?.name || '';
      await storeDoc({ bytes, name, mime: mimeOf(name, it.type), meta: { title: name.replace(/\.[^.]+$/, ''), folder: it.folder, cat: catForFolder(fById(it.folder)) || guessCat(name + ' ' + parentName), date: isoDay(it.mtime || Date.now()) } });
    } catch (e) { if (e.message === 'bloccato') break; prog.skipped++; }
    prog.done++; renderSheetIf('vprog');
  }
  prog.finished = true; renderSheetIf('vprog');
  if (ui.tab === 'archivio') renderPanel(true);
  runIndexQueue();
}
function renderSheetIf(type) { if (ui.sheet?.type === type) renderSheet(); }
function catForFolder(f) {
  for (const x of folderPath(f?.id)) { const c = DOC_CATS().find(c => VX.normTxt(c[1]) === VX.normTxt(x.name)); if (c) return c[0]; }
  return f ? guessCat(f.name) : '';
}
function guessCat(t) {
  const n = VX.normTxt(t);
  return /bollett|fattura.{0,30}(energia|gas|luce|acqua)|\benel\b|\beni plenitude|\ba2a\b|\bhera\b|\biren\b|\btim\b|vodafone|iliad|fastweb|\bwind|tari\b|servizio idrico/.test(n) ? 'bollette'
    : /busta paga|cedolin|retribuzion|netto (in busta|a pagare|del mese)|stipend/.test(n) ? 'buste'
    : /preventiv/.test(n) ? 'preventivi'
    : /polizza|assicura|\brca\b|sinistro/.test(n) ? 'assicurazioni'
    : /ricetta|referto|\basl\b|\bausl\b|ospedal|sanitari|farmac|esame/.test(n) ? 'salute'
    : /\b730\b|\bf24\b|agenzia delle entrate|\bimu\b|irpef|certificazione unica|estratto conto|\biban\b|\bbanca\b/.test(n) ? 'fisco'
    : /libretto|carta di circolazione|bollo auto|targa|revisione|tagliando|patente/.test(n) ? 'auto'
    : /condominio|mutuo|affitto|locazione|rogito|catast|planimetri/.test(n) ? 'casa'
    : /carta d.identita|passaporto|codice fiscale|tessera sanitaria|certificato di nascita/.test(n) ? 'identita' : 'altro';
}
// dal testo letto: tipo, data, importo e titolo suggeriti
function guessFromText(t) {
  const cat = guessCat(t);
  let date = '';
  const dm = t.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](20\d{2})\b/);
  if (dm) { const [, d, m, y] = dm.map(Number); if (m >= 1 && m <= 12 && d >= 1 && d <= 31) date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
  const am = t.match(/(totale(?: da pagare| fattura| documento)?|importo(?: da pagare| totale)?|netto (?:a pagare|in busta|del mese))[^\d\n]{0,40}(\d{1,3}(?:[.\s]\d{3})*,\d{2})/i);
  const amount = am ? am[2].replace(/\s/g, '') : '';
  const LBL = { bollette: 'Bolletta', buste: 'Busta paga', preventivi: 'Preventivo', assicurazioni: 'Polizza', salute: 'Documento medico', fisco: 'Documento fiscale', auto: 'Documento auto', casa: 'Documento casa', identita: 'Documento personale' };
  const brand = (t.match(/\b(Enel|Eni Plenitude|A2A|Hera|Iren|Acea|Edison|Sorgenia|TIM|Vodafone|WindTre|Iliad|Fastweb|Generali|Allianz|UnipolSai|Intesa Sanpaolo|UniCredit|Poste Italiane)\b/i) || [])[1];
  const when = date ? ` ${MESI[+date.slice(5, 7) - 1].toLowerCase()} ${date.slice(0, 4)}` : '';
  const title = LBL[cat] ? `${LBL[cat]}${brand ? ' ' + brand : ''}${when}` : '';
  return { cat, date, amount, title };
}

// ------------------------------------------------ scanner: foto -> foglio raddrizzato
async function scanAdd(file) {
  if (!file) return;
  let data = ui.sheet?.type === 'vscan' ? ui.sheet.data : null;
  if (!data) { data = { pages: [], mode: localStorage.getItem('vScanMode') || 'doc', step: 'pages' }; openSheet('vscan', data); }
  data.working = 'Cerco i bordi del foglio…'; renderSheet();
  const src = await VX.loadSource(file);
  const pg = { file, rot: 0, quad: VX.detectQuad(src), isNew: true };
  pg.srcW = src.width; pg.srcH = src.height; pg.srcThumb = srcPreview(src);
  src.width = src.height = 0;
  data.pages.push(pg); data.ci = data.pages.length - 1; data.step = 'crop'; data.working = '';
  renderSheet();
}
function srcPreview(c) { const k = Math.min(1, 1100 / Math.max(c.width, c.height)), t = document.createElement('canvas'); t.width = c.width * k; t.height = c.height * k; t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.8); }
// applica ritaglio + raddrizzamento + filtro a una pagina
async function scanProcess(pg, mode) {
  if (!pg.raw) {
    let src = await VX.loadSource(pg.file);
    if (pg.rot) { const r = VX.rotateCanvas(src, pg.rot); if (r !== src) { src.width = 0; src = r; } }
    const w = VX.warp(src, pg.quad, 2000); src.width = src.height = 0;
    pg.raw = await new Promise(r => w.toBlob(r, 'image/jpeg', 0.92)); w.width = w.height = 0;
  }
  let c = await VX.loadSource(pg.raw, 4000);
  if (pg.outRot) { const r = VX.rotateCanvas(c, pg.outRot); if (r !== c) { c.width = 0; c = r; } }
  VX.filterPage(c, mode);
  pg.jpeg = await VX.canvasJpeg(c, mode === 'photo' || mode === 'color' ? 0.78 : 0.7); pg.w = c.width; pg.h = c.height; pg.thumb = VX.thumb(c);
  c.width = c.height = 0;
}
// maniglie del ritaglio: si trascinano col dito
let cropDrag = null;
document.addEventListener('pointerdown', e => {
  const h = e.target.closest?.('.vh'); if (!h) return;
  e.preventDefault(); cropDrag = { i: +h.dataset.h, box: h.closest('.vcrop').getBoundingClientRect() };
  h.setPointerCapture?.(e.pointerId);
});
document.addEventListener('pointermove', e => {
  if (!cropDrag || ui.sheet?.type !== 'vscan') return;
  const d = ui.sheet.data, pg = d.pages[d.ci], b = cropDrag.box;
  const x = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y = Math.min(1, Math.max(0, (e.clientY - b.top) / b.height));
  pg.quad[cropDrag.i] = [x * pg.srcW, y * pg.srcH];
  drawCrop(pg);
});
document.addEventListener('pointerup', () => { cropDrag = null; });
function drawCrop(pg) {
  const box = $('.vcrop'); if (!box) return;
  const pts = pg.quad.map(([x, y]) => [x / pg.srcW * 100, y / pg.srcH * 100]);
  box.querySelectorAll('.vh').forEach((h, i) => { h.style.left = pts[i][0] + '%'; h.style.top = pts[i][1] + '%'; });
  box.querySelector('polygon').setAttribute('points', pts.map(p => p.join(',')).join(' '));
}

// =====================================================================  viste: BANCA
function viewBank() {
  const m = me(), p = partner();
  const forMe = S.rewards.filter(r => r.by !== S.me);
  const mine = S.rewards.filter(r => r.by === S.me);
  const txs = S.transactions.filter(t => t.userId === S.me).slice(0, 40);
  const earned = S.transactions.filter(t => t.userId === S.me && t.amount > 0).reduce((s, t) => s + t.amount, 0);
  return `
    ${headRow()}
    <div class="bank">
      <div class="eyebrow">Conto di ${esc(m.name)}</div>
      <div class="big">${money(m.balance)}</div>
      <div class="who"><span class="muted">Totale guadagnato</span><b class="money" style="font-size:16px">${money(earned)}</b></div>
      <div class="who" style="margin-top:6px;border:0;padding:0"><span class="muted">Conto di ${esc(p.name)}</span><b class="money" style="font-size:16px">${money(p.balance)}</b></div>
    </div>
    <div class="btns"><button class="btn primary" data-act="sheet" data-type="transfer">${ICONS.wallet} Invia denaro a ${esc(p.name)}</button></div>
    <div class="h2">Negozio</div>
    <div class="note" style="margin-top:-4px;margin-bottom:8px">Spendi i dollari guadagnati con le missioni. Chi offre il premio dovrà mantenerlo!</div>
    ${forMe.map(r => `<div class="shopitem"><span class="t">${esc(r.title)}<small class="muted" style="display:block;font-weight:400;font-size:12px">${r.by ? `Offerto da ${esc(user(r.by).name)}` : 'Premio di casa'}</small></span>
      <span class="p">${money(r.price)}</span><button class="btn sm primary" ${m.balance < r.price ? 'disabled' : ''} data-act="buy" data-id="${r.id}">Compra</button>
      ${!r.by ? `<button class="del" style="color:var(--muted2)" data-act="delReward" data-id="${r.id}">${ICONS.trash}</button>` : ''}</div>`).join('') || '<div class="muted">Nessun premio disponibile.</div>'}
    ${mine.length ? `<div class="label">Premi che offri tu a ${esc(p.name)}</div>${mine.map(r => `<div class="shopitem"><span class="t">${esc(r.title)}</span><span class="p">${money(r.price)}</span><button class="del" style="color:var(--muted)" data-act="delReward" data-id="${r.id}">${ICONS.trash}</button></div>`).join('')}` : ''}
    <button class="btn ghost sm" style="width:100%;margin-top:6px" data-act="sheet" data-type="reward">${ICONS.plus} Offri un nuovo premio</button>
    <div class="h2">Movimenti</div>
    <div class="list">${txs.map(t => `<div class="li"><span class="ic">${t.amount > 0 ? ICONS.soldi : ICONS.wallet}</span><div class="t"><b>${esc(t.label)}</b><small>${fmtWhen(t.ts)}</small></div>
      <div class="r ${t.amount > 0 ? 'money' : 'neg'}" style="font-family:var(--cond);font-weight:800;font-size:17px">${t.amount > 0 ? '+' : ''}${money(t.amount)}</div></div>`).join('') || '<div class="muted">Nessun movimento.</div>'}</div>`;
}

// =====================================================================  viste: PROFILO
function viewProfile() {
  const m = me(), p = partner();
  const done = S.missions.filter(x => x.assignee === S.me && x.status === 'completata' && x.createdBy !== S.me).length;
  const given = S.missions.filter(x => x.createdBy === S.me && x.assignee !== S.me).length;
  const pdone = S.missions.filter(x => x.assignee === p.id && x.status === 'completata' && x.createdBy !== p.id).length;
  const notifOk = 'Notification' in window && Notification.permission === 'granted' && S.hasPush;
  const ploc = S.locations[p.id];
  return `
    ${headRow()}
    <div class="eyebrow">Giocatore</div>
    <div class="h1">${esc(m.name)}</div>
    <div class="tiles">
      <div class="tile"><div class="k">Missioni compiute</div><div class="v">${done}</div><div class="s">${esc(p.name)}: ${pdone}</div></div>
      <div class="tile"><div class="k">Missioni date</div><div class="v">${given}</div><div class="s">&nbsp;</div></div>
    </div>

    ${S.ephemeral ? `<div class="card" style="border-left:3px solid var(--red);font-size:13px"><b>⚠ Dati non permanenti.</b> Il server non ha ancora un database: missioni e registri si perdono al prossimo riavvio. Va impostata la variabile DATABASE_URL su Render.</div>` : ''}
    <div class="h2">Notifiche</div>
    <div class="switch"><div class="t">Notifiche push<small>${notifOk ? 'Attive su questo dispositivo' : isIOS() && !navigator.standalone ? 'Su iPhone: prima aggiungi l’app alla schermata Home (Condividi › Aggiungi a Home), poi aprila da lì' : 'Ricevi missioni e promemoria anche ad app chiusa'}</small></div>
      ${notifOk ? `<button class="btn sm ghost" data-act="testPush">Prova</button>` : `<button class="btn sm primary" data-act="enablePush">Attiva</button>`}</div>
    <div class="switch"><div class="t">Avvisi di prossimità<small>Ti avvisa quando passi vicino al luogo di una tua missione (app aperta o in background)</small></div>${toggle('toggleGeo', pref.geo)}</div>
    <div class="switch"><div class="t">Condividi posizione con ${esc(p.name)}<small>${ploc ? `${esc(p.name)} ha aggiornato la sua ${ago(ploc.ts)}` : 'Vi vedrete sulla mappa come in partita'}</small></div>${toggle('toggleShare', pref.share)}</div>
    ${shortcutSection()}
    <div class="label">Raggio di avviso</div>
    ${seg('settings.radius', [[100, '100 m'], [150, '150 m'], [250, '250 m'], [500, '500 m']], S.settings.radius, 'saveRadius')}

    <div class="h2">Navigatore</div>
    <div class="note" style="margin-top:-4px;margin-bottom:8px">App usata quando tocchi "Naviga" (vale per questo telefono).</div>
    <div class="seg">${[['ask', 'Chiedi'], ['apple', 'Mappe'], ['google', 'Google Maps'], ['waze', 'Waze']].map(([k, l]) => `<button class="${(localStorage.getItem('navApp') || 'ask') === k ? 'on' : ''}" data-act="setNavApp" data-app="${k}">${l}</button>`).join('')}</div>

    <div class="h2">Casa</div>
    ${placePicker('home', 'Cerca il tuo indirizzo')}

    <div class="h2">Luoghi salvati</div>
    <div class="list">${S.places.map(pl => `<div class="li"><span class="ic">${icon(pl.type)}</span><div class="t"><b>${esc(pl.name)}</b><small>${esc(pl.label)}</small></div>
      <button class="del" data-act="flyTo" data-lat="${pl.lat}" data-lng="${pl.lng}">${ICONS.pin}</button><button class="del" data-act="delPlace" data-id="${pl.id}">${ICONS.trash}</button></div>`).join('') || '<div class="muted">Salva tabaccheria, farmacia, supermercato… li ritroverai quando crei una missione.</div>'}</div>
    <button class="btn ghost sm" style="width:100%;margin-top:8px" data-act="sheet" data-type="place">${ICONS.plus} Aggiungi luogo</button>

    <div class="h2">Personaggio</div>
    <div class="label">Nome</div><input class="input" id="myName" value="${esc(m.name)}">
    <div class="label">Colore</div>
    <div class="seg">${['#f27ebd', '#ff6b6b', '#ffd166', '#5fdc8a', '#7ad3f0', '#b48cff'].map(c => `<button class="${m.color === c ? 'on' : ''}" style="background:${c};width:44px" data-act="setColor" data-c="${c}">${m.color === c ? ICONS.check : ''}</button>`).join('')}</div>
    <div class="label">Pronome</div>
    ${seg('_pronoun', [['lui', 'Lui'], ['lei', 'Lei']], m.pronoun, 'savePronoun')}
    <div style="height:8px"></div><button class="btn ghost sm" style="width:100%" data-act="saveName">Salva nome</button>

    <div class="h2">Famiglia</div>
    <div class="label">Nome famiglia</div><input class="input" id="household" value="${esc(S.settings.household)}">
    <div class="label">Nome della bimba</div><input class="input" id="babyName" value="${esc(S.settings.babyName)}">
    <div style="height:8px"></div><button class="btn ghost sm" style="width:100%" data-act="saveFamily">Salva</button>

    <div class="h2">Sicurezza</div>
    ${S.pinWeak ? `<div class="note" style="color:#ff8fa3;margin-top:0"><b>PIN troppo corto.</b> Cambialo con uno di almeno 6 cifre.</div>` : ''}
    <div class="switch"><div class="t">PIN di casa<small>Almeno 6 cifre. Dopo pochi tentativi sbagliati l'accesso si blocca e vi arriva un avviso.</small></div><button class="btn sm ${S.pinWeak ? 'primary' : 'ghost'}" data-act="pinOpen">Cambia</button></div>
    <div class="switch"><div class="t">Dispositivi connessi<small>Vedi dove siete entrati e scollega quelli che non riconosci</small></div><button class="btn sm ghost" data-act="sessOpen">Vedi</button></div>
    <div class="switch"><div class="t">Altri dispositivi<small>Chiude le sessioni aperte su tutti gli altri telefoni e browser</small></div><button class="btn sm ghost" data-act="logoutOthers">Disconnetti</button></div>

    <div class="h2">Installa l'app</div>
    <div class="note">${isIOS() ? 'iPhone: apri questo sito con Safari › tocca Condividi › <b>Aggiungi alla schermata Home</b>. Le notifiche push su iPhone funzionano solo dall’app installata.' : 'Android/Chrome: menu ⋮ › <b>Installa app</b> (o "Aggiungi a schermata Home").'}</div>
    <div style="height:18px"></div>
    <button class="btn danger" data-act="logout">Esci</button>`;
}

function icsUrl() { return `${location.origin}/api/calendar.ics?k=${S.shortcutKey}`; }
function arriveUrl(placeId) { return `${location.origin}/api/arrive?k=${S.shortcutKey}&place=${placeId}`; }
function shortcutSection() {
  const list = [...(S.settings.home ? [{ id: 'home', name: 'Casa', type: 'casa' }] : []), ...S.places];
  return `<div class="switch" style="display:block"><div class="t">Avvisi di arrivo ad app chiusa<small>Con l'app <b>Comandi</b> di iPhone: quando arrivi in un luogo salvato, iOS avvisa il server e, se lì hai una missione, ti arriva la notifica. Si configura una volta per luogo, su ogni telefono.</small></div>
    <button class="btn ghost sm" style="width:100%;margin-top:10px" data-act="toggleHowto">${ui.howto ? 'Nascondi istruzioni' : 'Come si configura'}</button>
    ${ui.howto ? `<div class="card" style="font-size:13px;line-height:1.5">
      <b class="kbd">1.</b> Tocca <b>Copia link</b> accanto al luogo qui sotto.<br>
      <b class="kbd">2.</b> Apri <b>Comandi</b> › <b>Automazione</b> › <b>+</b> › <b>Arrivo</b>.<br>
      <b class="kbd">3.</b> In <b>Posizione</b> scegli lo stesso luogo (cerca l'indirizzo), poi seleziona <b>Esegui immediatamente</b> › <b>Avanti</b>.<br>
      <b class="kbd">4.</b> <b>Nuovo comando vuoto</b> › <b>Aggiungi azione</b> › cerca <b>Ottieni contenuto dell'URL</b> › tocca "URL" e <b>incolla</b> il link.<br>
      <b class="kbd">5.</b> Tocca <b>Fine</b>. Fatto: le notifiche push devono essere attive (sopra).</div>` : ''}
    <div class="list" style="margin-top:6px">${list.map(p => `<div class="li"><span class="ic">${icon(p.type)}</span><div class="t"><b>${esc(p.name)}</b></div>
      <button class="btn sm ghost" data-act="copyArrive" data-id="${p.id}">Copia link</button>
      <button class="btn sm ghost" data-act="testArrive" data-id="${p.id}" title="Prova">${ICONS.bell}</button></div>`).join('') || '<div class="muted" style="padding:8px 0">Imposta la casa e salva dei luoghi qui sotto per ottenere i link.</div>'}</div>
    <button class="btn sm ghost" style="width:100%;margin-top:8px;color:var(--muted)" data-act="rotateKey">Rigenera i link (disattiva i vecchi)</button></div>`;
}

// =====================================================================  SHEET (moduli modali)
function openSheet(type, data = {}) { ui.sheet = { type, data }; renderSheet(); }
function closeSheet() { ui.sheet = null; renderSheet(); renderPanel(true); syncMarkers(); }
function renderSheet() {
  const host = $('#sheet');
  if (!ui.sheet) { host.innerHTML = ''; return; }
  const { type, data } = ui.sheet;
  const f = SHEETS[type];
  host.innerHTML = `<div class="sheet-bg" data-act="sheetBg"><div class="sheet">
    <div class="hdr"><div class="h1">${f.title(data)}</div><button data-act="closeSheet">${ICONS.close}</button></div>${f.body(data)}</div></div>`;
}
const now5 = () => toLocalInput(Date.now());
const SHEETS = {
  vsetup: {
    title: d => d.step === 2 ? 'Codice di recupero' : 'Crea l’archivio',
    body: d => d.step === 2 ? `
      <div class="note" style="margin-top:0">Se un giorno dimenticate la frase, questo codice è <b>l'unico modo</b> per riaprire l'archivio. Scrivetelo su carta e conservatelo in casa (o in un gestore di password). Non mandatelo per messaggio.</div>
      <div class="vrec">${d.rec}</div>
      <button class="btn ghost sm" style="width:100%" data-act="vCopyRec">Copia codice</button>
      <div class="switch"><div class="t">L'ho scritto e messo al sicuro</div>${toggle('vRecSaved', d.saved)}</div>
      <div style="height:10px"></div><button class="btn primary" data-act="vSetupDone" ${d.saved ? '' : 'disabled'}>${ICONS.check} Fatto</button>` : `
      <div class="note" style="margin-top:0">Scegliete una <b>frase segreta</b> che conoscete solo voi due: servirà per aprire l'archivio (dopo potrete usare Face ID). Il consiglio: 4 o più parole a caso, es. <i>gatto pizza lampione nuvola</i>.</div>
      <div class="label">Frase segreta</div><input class="input" type="password" id="vNew1" autocomplete="new-password" data-bind="sheet.data.p1" data-after="vStrength" value="${esc(d.p1 || '')}">
      <div class="vstr s${VX.strength(d.p1).score}" id="vStr"><i></i><i></i><i></i><i></i><span>${VX.strength(d.p1).label}</span></div>
      <div class="label">Ripeti la frase</div><input class="input" type="password" autocomplete="new-password" data-bind="sheet.data.p2" value="${esc(d.p2 || '')}">
      <div class="switch"><div class="t">Ho capito<small>Se perdiamo sia la frase sia il codice di recupero, i documenti non si possono più aprire: nessuno può recuperarli.</small></div>${toggle('vAck', d.ack)}</div>
      ${d.busy ? `<div class="note">${esc(d.busy)}</div>` : ''}
      <div style="height:10px"></div><button class="btn primary" data-act="vSetup" ${d.busy ? 'disabled' : ''}>${ICONS.shield} Crea archivio cifrato</button>`,
  },
  vrec: {
    title: () => 'Codice di recupero',
    body: d => `
      <div class="note" style="margin-top:0">Inserisci il codice di recupero che avete salvato quando avete creato l'archivio (20 caratteri, es. ABCD-EFGH-…).</div>
      <input class="input" data-bind="sheet.data.code" value="${esc(d.code || '')}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" style="font-family:ui-monospace,monospace;letter-spacing:.08em">
      ${d.busy ? `<div class="note">${esc(d.busy)}</div>` : ''}
      <div style="height:10px"></div><button class="btn primary" data-act="vUnlockRec" ${d.busy ? 'disabled' : ''}>${ICONS.unlock} Apri con il codice</button>
      <div class="note">Dopo l'apertura potrete impostare una nuova frase da "Sicurezza archivio".</div>
      <button class="btn danger sm" style="width:100%;margin-top:14px" data-act="vResetOpen">Ho perso anche il codice: elimina l'archivio</button>`,
  },
  vreset: {
    title: () => 'Elimina archivio',
    body: d => `
      <div class="note" style="margin-top:0;color:#ff8fa3"><b>Tutti i documenti verranno cancellati per sempre.</b> Usalo solo se avete perso frase e codice di recupero, o se volete ricominciare da zero.</div>
      <div class="note">${VX.isOpen() ? 'L’archivio è aperto: l’eliminazione è immediata.' : 'Per sicurezza, senza la frase l’eliminazione parte <b>dopo 72 ore</b>: entrambi riceverete un avviso e potrete annullarla. Così chi scoprisse il PIN non può distruggere i vostri documenti.'}</div>
      <div class="label">PIN dell'app per confermare</div><input class="input pin" type="password" inputmode="numeric" maxlength="12" data-bind="sheet.data.pin" autocomplete="off">
      <div style="height:10px"></div><button class="btn danger" data-act="vReset">${ICONS.trash} ${VX.isOpen() ? 'Elimina tutto' : 'Programma l’eliminazione'}</button>`,
  },
  vpass: {
    title: () => 'Cambia frase segreta',
    body: d => `
      <div class="label">Frase attuale</div><input class="input" type="password" autocomplete="off" data-bind="sheet.data.old" value="${esc(d.old || '')}">
      <div class="label">Nuova frase</div><input class="input" type="password" autocomplete="new-password" data-bind="sheet.data.p1" data-after="vStrength" value="${esc(d.p1 || '')}">
      <div class="vstr s${VX.strength(d.p1).score}" id="vStr"><i></i><i></i><i></i><i></i><span>${VX.strength(d.p1).label}</span></div>
      <div class="label">Ripeti la nuova frase</div><input class="input" type="password" autocomplete="new-password" data-bind="sheet.data.p2" value="${esc(d.p2 || '')}">
      <div class="note">Comunicala a ${esc(partner().name)} di persona. Face ID e codice di recupero continuano a funzionare.</div>
      ${d.busy ? `<div class="note">${esc(d.busy)}</div>` : ''}
      <div style="height:10px"></div><button class="btn primary" data-act="vPassSave" ${d.busy ? 'disabled' : ''}>${ICONS.check} Cambia frase</button>`,
  },
  vscan: {
    title: d => d.step === 'crop' ? 'Ritaglia il foglio' : 'Scanner',
    body: d => {
      if (d.step === 'crop') {
        const pg = d.pages[d.ci], pts = pg.quad.map(([x, y]) => [x / pg.srcW * 100, y / pg.srcH * 100]);
        return `<div class="note" style="margin-top:0">Trascina i 4 angoli sui bordi del foglio: verrà raddrizzato come in uno scanner.</div>
          <div class="vcrop" style="aspect-ratio:${pg.srcW}/${pg.srcH}"><img src="${pg.srcThumb}" alt="" draggable="false">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="${pts.map(p => p.join(',')).join(' ')}"/></svg>
            ${pts.map((p, i) => `<span class="vh" data-h="${i}" style="left:${p[0]}%;top:${p[1]}%"></span>`).join('')}</div>
          <div class="btns"><button class="btn ghost sm" data-act="vCropFull">Tutta la foto</button><button class="btn ghost sm" data-act="vCropAuto">Rileva bordi</button><button class="btn ghost sm" data-act="vCropRot">↻ Ruota</button></div>
          ${d.working ? `<div class="note"><span class="spin"></span> ${esc(d.working)}</div>` : ''}
          <div class="btns"><button class="btn ghost" data-act="vCropCancel">${pg.isNew ? 'Scarta' : 'Annulla'}</button><button class="btn primary" data-act="vCropOk" ${d.working ? 'disabled' : ''}>${ICONS.check} Conferma</button></div>`;
      }
      return `
      <div class="vpages">${d.pages.map((p, i) => `<div class="vpage">${p.thumb ? `<img src="${p.thumb}" alt="" data-act="vCropEdit" data-i="${i}">` : '<i class="spin"></i>'}<span>${i + 1}</span>
        <div class="vpage-b"><button data-act="vPageMove" data-i="${i}" ${i ? '' : 'disabled'} title="Sposta prima">‹</button><button data-act="vRot" data-i="${i}" title="Ruota">↻</button><button data-act="vCropEdit" data-i="${i}" title="Ritaglia">${ICONS.crop}</button><button data-act="vDelPage" data-i="${i}" title="Elimina">${ICONS.trash}</button></div></div>`).join('')}
        <label class="vpage add">${ICONS.camera}<span>Aggiungi pagina</span><input type="file" accept="image/*" capture="environment" id="vScanMore" hidden></label></div>
      <div class="label">Stile</div>
      <div class="seg">${[['doc', 'Documento'], ['color', 'Colore'], ['photo', 'Originale']].map(([k, l]) => `<button class="${d.mode === k ? 'on' : ''}" data-act="vScanMode" data-m="${k}">${l}</button>`).join('')}</div>
      <div class="note">${d.mode === 'doc' ? 'Carta bianca e testo nero, ombre eliminate: come una fotocopia.' : d.mode === 'color' ? 'Mantiene i colori (timbri, loghi) ma schiarisce la carta.' : 'La foto raddrizzata, senza ritocchi.'} Al salvataggio il testo viene letto sul telefono: il PDF sarà ricercabile e potrai trovarlo cercando una parola.</div>
      ${d.working ? `<div class="note"><span class="spin"></span> ${esc(d.working)}</div>` : ''}
      <div style="height:10px"></div><button class="btn primary" data-act="vScanDone" ${d.pages.length && !d.working && d.pages.every(p => p.jpeg) ? '' : 'disabled'}>${ICONS.check} Salva PDF (${d.pages.length} ${d.pages.length === 1 ? 'pagina' : 'pagine'})</button>`;
    },
  },
  vdoc: {
    title: d => d.editId ? 'Dettagli documento' : 'Nuovo documento',
    body: d => `
      ${d.editId ? '' : `<div class="vfile">${ICONS.file}<div><b>${esc(d.name)}</b><small>${fmtSize(d.bytes?.length || 0)}${d.pages ? ` · ${d.pages} pagine` : ''} · verrà cifrato sul telefono${d.text ? ' · testo letto ✓' : ''}</small></div></div>`}
      <div class="label">Titolo</div><input class="input" data-bind="sheet.data.title" value="${esc(d.title || '')}" placeholder="Es. Bolletta luce novembre">
      <div class="label">Cartella</div>
      <button class="vpick" data-act="vDocFolder">${ICONS.folder}<span>${esc(pathTxt(d.folder) || 'Archivio (principale)')}</span>${ICONS.chev}</button>
      <div class="label">Tipo</div>
      <div class="seg">${DOC_CATS().map(([k, l]) => `<button class="${d.cat === k ? 'on' : ''}" data-act="vPickCat" data-cat="${k}">${esc(l)}</button>`).join('')}</div>
      <div class="row"><div><div class="label">Data documento</div><input class="input" type="date" data-bind="sheet.data.date" value="${d.date || ''}"></div>
        <div><div class="label">Importo € <small>opz.</small></div><input class="input" inputmode="decimal" data-bind="sheet.data.amount" value="${esc(d.amount || '')}" placeholder="0,00"></div></div>
      <div class="label">Scadenza <small>opzionale · es. pagamento, rinnovo polizza</small></div><input class="input" type="date" data-bind="sheet.data.due" value="${d.due || ''}">
      <div class="label">Note <small>opzionale</small></div><input class="input" data-bind="sheet.data.notes" value="${esc(d.notes || '')}">
      ${d.busy ? `<div class="note"><span class="spin"></span> ${esc(d.busy)}</div>` : ''}
      <div style="height:14px"></div><button class="btn primary" data-act="vDocSave" ${d.busy ? 'disabled' : ''}>${ICONS.shield} ${d.editId ? 'Salva' : 'Cifra e archivia'}</button>`,
  },
  vupload: {
    title: () => 'Carica',
    body: () => `
      <div class="note" style="margin-top:0">Verrà salvato in: <b>${esc(pathTxt(VS.cur) || 'Archivio')}</b></div>
      <label class="vopt">${ICONS.file}<div><b>File</b><small>Uno o più file insieme: PDF, Word, Excel, foto…</small></div><input type="file" multiple id="vFiles" hidden></label>
      ${isIOS() ? '' : `<label class="vopt">${ICONS.folder}<div><b>Cartella intera</b><small>Con tutte le sottocartelle</small></div><input type="file" webkitdirectory multiple id="vDir" hidden></label>`}
      <label class="vopt">${ICONS.zip}<div><b>Cartella compressa (.zip)</b><small>Viene ricreata con sottocartelle e file</small></div><input type="file" accept=".zip,application/zip" id="vZip" hidden></label>
      ${isIOS() ? `<div class="note"><b>Per caricare una cartella da iPhone:</b> apri l'app <b>File</b>, tieni premuto sulla cartella › <b>Comprimi</b>. Poi scegli qui "Cartella compressa" e seleziona lo ZIP: verrà ricreata identica, con tutte le sottocartelle.</div>` : '<div class="note">Puoi anche trascinare file e cartelle direttamente sulla lista dell\'archivio.</div>'}`,
  },
  vprog: {
    title: d => d.finished ? 'Caricamento completato' : 'Caricamento…',
    body: d => `
      <div class="vbar" style="height:10px"><i style="width:${(d.done / Math.max(1, d.total) * 100).toFixed(1)}%"></i></div>
      <div class="note">${d.done} di ${d.total}${d.skipped ? ` · ${d.skipped} saltati (vuoti o oltre 38 MB)` : ''}</div>
      ${d.finished ? `<div style="height:8px"></div><button class="btn primary" data-act="closeSheet">${ICONS.check} Fatto</button>
        <div class="note">Il testo di scansioni e foto verrà letto in sottofondo per la ricerca.</div>` : `<div class="note" style="word-break:break-all"><span class="spin"></span> ${esc(d.label)}</div>
        <div class="note">Tieni l'app aperta finché non ha finito. Ogni file viene cifrato sul telefono prima dell'invio.</div>
        <button class="btn ghost sm" style="width:100%" data-act="vProgStop">Interrompi</button>`}`,
  },
  vmenu: {
    title: d => d.kind === 'folder' ? (fById(d.id)?.name || 'Cartella') : (VS.docs.find(x => x.id === d.id)?.m.title || 'Documento'),
    body: d => d.kind === 'folder' ? `
      <div class="vmenu">
        <button data-act="vGo" data-id="${d.id}">${ICONS.folder} Apri</button>
        <button data-act="vRenameOpen" data-kind="folder" data-id="${d.id}">${ICONS.edit} Rinomina</button>
        <button data-act="vMoveOne" data-kind="folder" data-id="${d.id}">${ICONS.move} Sposta in…</button>
        <button data-act="vNewFolder" data-parent="${d.id}">${ICONS.folderPlus} Nuova sottocartella</button>
        <button data-act="vDelOpen" data-kind="folder" data-id="${d.id}" class="neg">${ICONS.trash} Elimina</button>
      </div>` : `
      <div class="vmenu">
        ${d.inviewer ? '' : `<button data-act="vOpen" data-id="${d.id}">${ICONS.file} Apri</button>`}
        <button data-act="vRenameOpen" data-kind="doc" data-id="${d.id}">${ICONS.edit} Rinomina</button>
        <button data-act="vMoveOne" data-kind="doc" data-id="${d.id}">${ICONS.move} Sposta in…</button>
        <button data-act="vEdit" data-id="${d.id}">${ICONS.cal} Dettagli (tipo, data, importo, scadenza)</button>
        <button data-act="vOpenText" data-id="${d.id}">${ICONS.search} Testo riconosciuto</button>
        <button data-act="vDelOpen" data-kind="doc" data-id="${d.id}" class="neg">${ICONS.trash} Elimina</button>
      </div>`,
  },
  vrename: {
    title: d => d.kind === 'new' ? 'Nuova cartella' : 'Rinomina',
    body: d => `
      ${d.kind === 'new' ? `<div class="note" style="margin-top:0">Dentro: <b>${esc(pathTxt(d.parent) || 'Archivio')}</b></div>` : ''}
      <input class="input" id="vName" data-bind="sheet.data.name" value="${esc(d.name || '')}" placeholder="${d.kind === 'doc' ? 'Nome documento' : 'Nome cartella'}" autocomplete="off">
      <div style="height:12px"></div><button class="btn primary" data-act="vRenameSave">${ICONS.check} ${d.kind === 'new' ? 'Crea' : 'Salva'}</button>`,
  },
  vmove: {
    title: d => d.pick ? 'Scegli la cartella' : `Sposta ${d.items.length === 1 ? (d.items[0].kind === 'folder' ? '“' + esc(fById(d.items[0].id)?.name || '') + '”' : '“' + esc(VS.docs.find(x => x.id === d.items[0].id)?.m.title || '') + '”') : d.items.length + ' elementi'}`,
    body: d => {
      const blocked = new Set(); for (const it of d.items || []) if (it.kind === 'folder') { blocked.add(it.id); descendants(it.id).forEach(x => blocked.add(x)); }
      const node = (id, depth) => {
        const kids = subFolders(id).filter(f => !blocked.has(f.id)), open = d.open.includes(id) || !id;
        return `<div class="vtree-r ${d.target === id ? 'on' : ''}" style="padding-left:${8 + depth * 16}px">
            ${kids.length ? `<button class="vtw ${open ? 'open' : ''}" data-act="vTreeOpen" data-id="${id}">${ICONS.chev}</button>` : '<span class="vtw"></span>'}
            <button class="vtn" data-act="vTreePick" data-id="${id}">${id ? ICONS.folder : ICONS.shield}<span>${id ? esc(fById(id).name) : 'Archivio (principale)'}</span></button></div>
          ${open ? kids.map(f => node(f.id, depth + 1)).join('') : ''}`;
      };
      return `<div class="vtree">${node('', 0)}</div>
        <button class="btn ghost sm" style="width:100%;margin-top:8px" data-act="vTreeNew">${ICONS.folderPlus} Nuova cartella in “${esc(d.target ? fById(d.target)?.name : 'Archivio')}”</button>
        <div style="height:10px"></div><button class="btn primary" data-act="vMoveDo">${ICONS.check} ${d.pick ? 'Scegli' : 'Sposta qui'}</button>`;
    },
  },
  vdelete: {
    title: () => 'Elimina',
    body: d => {
      const folders = d.items.filter(i => i.kind === 'folder'), docs = d.items.filter(i => i.kind === 'doc');
      const inside = folders.reduce((a, it) => { const c = countIn(it.id); return { docs: a.docs + c.docs, folders: a.folders + c.folders }; }, { docs: 0, folders: 0 });
      const what = [docs.length ? `${docs.length} ${docs.length === 1 ? 'documento' : 'documenti'}` : '', folders.length ? `${folders.length} ${folders.length === 1 ? 'cartella' : 'cartelle'}` : ''].filter(Boolean).join(' e ');
      return `<div class="note" style="margin-top:0">Stai eliminando <b>${what}</b>.${inside.docs || inside.folders ? ` Dentro ${folders.length === 1 ? 'la cartella' : 'le cartelle'} ci sono <b>${inside.docs} documenti</b>${inside.folders ? ` e ${inside.folders} sottocartelle` : ''}.` : ''}</div>
        ${folders.length && (inside.docs || inside.folders) ? `<button class="btn ghost" data-act="vDelDo" data-keep="1">${ICONS.folder} Elimina solo ${folders.length === 1 ? 'la cartella' : 'le cartelle'}, sposta il contenuto un livello sopra</button><div style="height:8px"></div>` : ''}
        <button class="btn danger" data-act="vDelDo">${ICONS.trash} Sposta nel cestino${inside.docs || inside.folders ? ', contenuto compreso' : ''}</button>
        <div class="note">Resta nel <b>Cestino</b> per 30 giorni: da lì potete ripristinarlo.</div>`;
    },
  },
  sessions: {
    title: () => 'Dispositivi connessi',
    body: d => !d.list ? '<div class="muted">Caricamento…</div>' : `
      <div class="note" style="margin-top:0">Ogni accesso con il PIN crea una sessione. Se ne vedi una che non riconosci, scollegala e cambia subito il PIN.</div>
      <div class="list">${d.list.map(x => `<div class="li"><span class="av" style="background:${esc(user(x.u).color || '#f27ebd')}">${esc(user(x.u).initial || '?')}</span>
        <div class="t"><b>${esc(x.ua)}${x.current ? ' · <span style="color:var(--green)">questo</span>' : ''}</b><small>${esc(user(x.u).name || '?')} · entrato ${fmtDay(x.c)} · attivo ${ago(x.l)}${x.ip ? ' · ' + esc(x.ip) : ''}</small></div>
        ${x.current ? '' : `<button class="btn sm ghost" data-act="sessDrop" data-id="${esc(x.id)}">Scollega</button>`}</div>`).join('')}</div>`,
  },
  pin: {
    title: () => 'Cambia PIN',
    body: d => `
      ${d.weak ? `<div class="note" style="margin-top:0;color:#ff8fa3"><b>Il PIN di casa è troppo corto.</b> Con 4 cifre ci sono solo 10.000 combinazioni: sceglietene uno di almeno 6 cifre (1 milione di combinazioni).</div>` : ''}
      <div class="note" style="${d.weak ? '' : 'margin-top:0'}">Il PIN è condiviso: cambiandolo, anche ${esc(partner().name)} dovrà usare quello nuovo e tutti gli altri dispositivi verranno disconnessi.</div>
      <div class="label">PIN attuale</div><input class="input pin" type="password" inputmode="numeric" maxlength="12" data-bind="sheet.data.old" autocomplete="off">
      <div class="label">Nuovo PIN <small>da 6 a 12 cifre</small></div><input class="input pin" type="password" inputmode="numeric" maxlength="12" data-bind="sheet.data.p1" autocomplete="off">
      <div class="label">Ripeti nuovo PIN</div><input class="input pin" type="password" inputmode="numeric" maxlength="12" data-bind="sheet.data.p2" autocomplete="off">
      <div style="height:10px"></div><button class="btn primary" data-act="savePin">${ICONS.check} Cambia PIN</button>`,
  },
  feed: {
    title: () => 'Pasto',
    body: d => `
      <div class="label">Tipo</div>${seg('sheet.data.kind', [['biberon', 'Biberon'], ['seno', 'Seno'], ['pappa', 'Pappa']], d.kind, 'sheet')}
      ${d.kind === 'seno' ? `<div class="label">Lato</div>${seg('sheet.data.side', [['sx', 'Sinistro'], ['dx', 'Destro'], ['entrambi', 'Entrambi']], d.side)}
        <div class="label">Durata (minuti)</div><input class="input" type="number" inputmode="numeric" data-bind="sheet.data.minutes" data-num="1" value="${d.minutes || ''}">` : ''}
      ${d.kind === 'pappa' ? `<div class="label">Cosa ha mangiato</div><input class="input" data-bind="sheet.data.food" value="${esc(d.food || '')}" placeholder="Es. omogeneizzato di mela">` : ''}
      ${d.kind !== 'seno' ? `<div class="label">Quantità (${d.kind === 'pappa' ? 'g' : 'ml'})</div>
        ${seg('sheet.data.amount', [30, 60, 90, 120, 150, 180, 210].map(v => [v, v]), d.amount, 'sheetAmount')}
        <div style="height:6px"></div><input class="input" type="number" inputmode="numeric" id="amountInput" data-bind="sheet.data.amount" data-num="1" value="${d.amount || ''}">` : ''}
      <div class="label">Quando</div><input class="input" type="datetime-local" data-bind="sheet.data.time" value="${d.time}">
      <div class="label">Note <small>opzionale</small></div><input class="input" data-bind="sheet.data.notes" value="${esc(d.notes || '')}">
      <div style="height:14px"></div><button class="btn primary" data-act="saveBaby" data-col="feeds">${ICONS.check} Registra pasto</button>`,
  },
  med: {
    title: () => 'Medicina',
    body: d => `
      <div class="label">Medicina</div>
      <div class="seg">${S.medTypes.map(mt => `<button class="${d.medId === mt.id ? 'on' : ''}" data-act="pickMed" data-id="${mt.id}">${esc(mt.name)}</button>`).join('')}<button class="${!d.medId ? 'on' : ''}" data-act="pickMed" data-id="">Altro</button></div>
      ${!d.medId ? `<div class="label">Nome</div><input class="input" data-bind="sheet.data.name" value="${esc(d.name || '')}" placeholder="Nome medicina">` : ''}
      <div class="row"><div><div class="label">Dose</div><input class="input" data-bind="sheet.data.dose" value="${esc(d.dose || '')}" placeholder="Es. 2,5"></div>
        <div><div class="label">Unità</div><input class="input" data-bind="sheet.data.unit" value="${esc(d.unit || '')}" placeholder="ml"></div></div>
      ${d.warn ? `<div class="note" style="color:var(--yellow)">⚠ ${esc(d.warn)}</div>` : ''}
      <div class="label">Quando</div><input class="input" type="datetime-local" data-bind="sheet.data.time" value="${d.time}">
      <div class="label">Note <small>opzionale</small></div><input class="input" data-bind="sheet.data.notes" value="${esc(d.notes || '')}">
      <div style="height:14px"></div><button class="btn primary" data-act="saveBaby" data-col="meds">${ICONS.check} Registra medicina</button>`,
  },
  sleep: {
    title: d => d.id ? 'Modifica pisolino' : 'Pisolino',
    body: d => `
      ${!d.id && !d.manual ? `
        <button class="btn primary" data-act="${d.open ? 'sleepEnd' : 'sleepStart'}">${d.open ? `${ICONS.sun} Si è svegliata adesso` : `${ICONS.moon} Si è addormentata adesso`}</button>
        <div class="note">${d.open ? `Dorme dalle ${fmtTime(d.open.ts)} (${dur(Date.now() - d.open.ts)}).` : 'Il timer parte ora: quando si sveglia tocca "Si è svegliata".'}</div>
        ${d.open ? '' : `
        <div class="label" style="margin-top:16px">Si è addormentata prima?</div>
        <div class="chips">${[10, 20, 30, 45, 60].map(m => `<button class="chip" data-act="sleepAgo" data-m="${m}">${m < 60 ? m + ' min' : '1 ora'} fa</button>`).join('')}</div>
        <div class="label">Oppure scegli l’ora di inizio</div>
        <input class="input" type="time" data-bind="sheet.data.from" value="${d.from || ''}">
        <div style="height:8px"></div><button class="btn ghost" data-act="sleepFrom">${ICONS.moon} Dorme da quest’ora</button>`}
        <button class="btn ghost sm" style="width:100%;margin-top:14px" data-act="sleepManual">Pisolino già finito (inizio e fine)</button>` : `
        <div class="row"><div><div class="label">Inizio</div><input class="input" type="datetime-local" data-bind="sheet.data.start" value="${d.start}"></div></div>
        <div class="row"><div><div class="label">Fine <small>vuoto = dorme ancora</small></div><input class="input" type="datetime-local" data-bind="sheet.data.end" value="${d.end || ''}"></div></div>
        <div class="label">Note <small>opzionale</small></div><input class="input" data-bind="sheet.data.notes" value="${esc(d.notes || '')}">
        <div style="height:14px"></div><button class="btn primary" data-act="saveSleep">${ICONS.check} Salva</button>
        ${d.id ? `<div style="height:8px"></div><button class="btn ghost sm" style="width:100%" data-act="delBaby" data-col="sleeps" data-id="${d.id}">${ICONS.trash} Elimina</button>` : ''}`}`,
  },
  diaper: {
    title: () => 'Pannolino',
    body: d => `
      <div class="label">Contenuto</div>${seg('sheet.data.kind', [['pipì', 'Pipì'], ['cacca', 'Cacca'], ['entrambi', 'Entrambi']], d.kind)}
      <div class="label">Quando</div><input class="input" type="datetime-local" data-bind="sheet.data.time" value="${d.time}">
      <div class="label">Note <small>opzionale</small></div><input class="input" data-bind="sheet.data.notes" value="${esc(d.notes || '')}">
      <div style="height:14px"></div><button class="btn primary" data-act="saveBaby" data-col="diapers">${ICONS.check} Registra</button>`,
  },
  medtype: {
    title: () => 'Medicine',
    body: d => `
      <div class="list">${S.medTypes.map(mt => `<div class="li"><span class="ic">${ICONS.pill}</span><div class="t"><b>${esc(mt.name)}</b><small>${mt.dose ? `${esc(mt.dose)} ${esc(mt.unit)} · ` : ''}${mt.intervalH ? `ogni ${mt.intervalH} h` : 'senza intervallo'}</small></div><button class="del" data-act="delMedType" data-id="${mt.id}">${ICONS.trash}</button></div>`).join('')}</div>
      <div class="label">Nuova medicina</div><input class="input" data-bind="sheet.data.name" value="${esc(d.name || '')}" placeholder="Nome">
      <div class="row"><div><div class="label">Dose abituale</div><input class="input" data-bind="sheet.data.dose" value="${esc(d.dose || '')}" placeholder="2,5"></div>
        <div><div class="label">Unità</div><input class="input" data-bind="sheet.data.unit" value="${esc(d.unit || 'ml')}"></div>
        <div><div class="label">Ogni (ore)</div><input class="input" type="number" inputmode="decimal" data-bind="sheet.data.intervalH" data-num="1" value="${d.intervalH || ''}" placeholder="6"></div></div>
      <div style="height:14px"></div><button class="btn primary" data-act="saveMedType">${ICONS.plus} Aggiungi</button>`,
  },
  transfer: {
    title: () => 'Bonifico',
    body: d => `
      <div class="note">Saldo disponibile: <b class="money">${money(me().balance)}</b></div>
      <div class="label">Importo</div>${seg('sheet.data.amount', [[100, '$100'], [500, '$500'], [1000, '$1K'], [5000, '$5K']], d.amount, 'sheetAmount')}
      <div style="height:6px"></div><input class="input" id="amountInput" type="number" inputmode="numeric" data-bind="sheet.data.amount" data-num="1" value="${d.amount || ''}">
      <div class="label">Causale</div><input class="input" data-bind="sheet.data.note" value="${esc(d.note || '')}" placeholder="Per la cena di ieri">
      <div style="height:14px"></div><button class="btn primary" data-act="doTransfer">Invia a ${esc(partner().name)}</button>`,
  },
  reward: {
    title: () => 'Nuovo premio',
    body: d => `
      <div class="note">Un premio che offri a ${esc(partner().name)}: potrà comprarlo con i dollari delle missioni.</div>
      <div class="label">Premio</div><input class="input" data-bind="sheet.data.title" value="${esc(d.title || '')}" placeholder="Es. Cena fuori, scegli tu">
      <div class="label">Prezzo</div><input class="input" type="number" inputmode="numeric" data-bind="sheet.data.price" data-num="1" value="${d.price || ''}" placeholder="5000">
      <div style="height:14px"></div><button class="btn primary" data-act="saveReward">${ICONS.plus} Metti in vendita</button>`,
  },
  place: {
    title: () => 'Nuovo luogo',
    body: d => `
      <div class="label">Nome</div><input class="input" data-bind="sheet.data.name" value="${esc(d.name || '')}" placeholder="Es. Tabaccheria sotto casa">
      <div class="label">Tipo</div>
      <div class="seg icons">${PLACE_TYPES.map(([k, l]) => `<button class="${d.type === k ? 'on' : ''}" data-act="seg" data-path="sheet.data.type" data-val="${k}" title="${l}">${icon(k)}</button>`).join('')}</div>
      <div class="label">Posizione</div>
      ${placePicker('newplace')}
      <div style="height:14px"></div><button class="btn primary" data-act="savePlaceSheet">${ICONS.star} Salva luogo</button>`,
  },
  nav: {
    title: () => 'Naviga con…',
    body: () => `
      ${Object.entries(NAV_APPS).map(([k, a]) => `<button class="btn ${k === 'apple' ? 'primary' : 'ghost'}" style="margin-top:8px" data-act="navGo" data-app="${k}">${ICONS.nav} ${a.label}</button>`).join('')}
      <div class="switch"><div class="t">Ricorda la scelta<small>Si cambia in Profilo › Navigatore</small></div>${toggle('navRemember', ui.navRemember)}</div>
      <div class="note">Google Maps e Waze si aprono nell'app se è installata, altrimenti nel browser.</div>`,
  },
  calendar: {
    title: () => 'Collega calendario',
    body: d => `
      <div class="card" style="font-size:13px;line-height:1.5">
        Su iPhone, da chi ha <b>creato</b> il calendario condiviso:<br>
        <b class="kbd">1.</b> App <b>Calendario</b> › <b>Calendari</b> (in basso) › tocca <b>ⓘ</b> accanto al calendario.<br>
        <b class="kbd">2.</b> Attiva <b>Calendario pubblico</b> › <b>Condividi link…</b> › <b>Copia</b>.<br>
        <b class="kbd">3.</b> Incolla qui sotto il link (inizia con <i>webcal://</i>).<br>
        <span class="muted">Chi ha il link può vedere gli eventi: non condividerlo. Gli eventi si aggiornano ogni 15 minuti e qui sono in sola lettura.</span>
      </div>
      <div class="label">Nome</div><input class="input" data-bind="sheet.data.name" value="${esc(d.name || '')}" placeholder="Famiglia">
      <div class="label">Link del calendario</div><input class="input" data-bind="sheet.data.url" value="${esc(d.url || '')}" placeholder="webcal://p…-caldav.icloud.com/published/2/…" autocapitalize="off" autocorrect="off">
      <div class="label">Colore</div>
      <div class="seg">${['#7ad3f0', '#5fdc8a', '#ffd166', '#b48cff', '#ff6b6b', '#f27ebd'].map(c => `<button class="${d.color === c ? 'on' : ''}" style="background:${c};width:44px" data-act="seg" data-path="sheet.data.color" data-val="${c}">${d.color === c ? ICONS.check : ''}</button>`).join('')}</div>
      <div style="height:14px"></div><button class="btn primary" data-act="saveCalendar">${ICONS.cal} Collega</button>`,
  },
  extEvent: {
    title: () => 'Evento iPhone',
    body: d => `
      <div class="mcard"><div class="sub">${esc(d.calName || 'Calendario iPhone')}</div><div class="hd"><h3>${esc(d.title)}</h3></div>
        <p>${d.allDay ? `${fmtDay(d.start)} · tutto il giorno` : `${fmtDay(d.start)} · ${fmtTime(d.start)}${d.end ? '–' + fmtTime(d.end) : ''}`}</p>
        ${d.location ? `<div class="ft">${ICONS.pin}<span class="grow">${esc(d.location)}</span></div>` : ''}
        ${d.notes ? `<p class="muted">${esc(d.notes)}</p>` : ''}</div>
      ${d.location ? `<div class="btns"><a class="btn ghost" href="https://maps.apple.com/?q=${encodeURIComponent(d.location)}" target="_blank" rel="noopener">${ICONS.nav} Apri in Mappe</a></div>` : ''}
      <div class="note">Per modificarlo usa l'app Calendario di iPhone.</div>`,
  },
  icsfeed: {
    title: () => 'Nel Calendario iPhone',
    body: () => `
      <div class="note">Gli appuntamenti creati qui (e le tue missioni con scadenza) compaiono nell'app Calendario di iPhone, aggiornati in automatico.</div>
      <div class="btns"><a class="btn primary" href="${icsUrl().replace(/^https?/, 'webcal')}">${ICONS.cal} Iscriviti</a><button class="btn ghost" data-act="copyIcs">Copia link</button></div>
      <div class="card" style="font-size:13px;line-height:1.5">Se <b>Iscriviti</b> non apre il Calendario: <b>Impostazioni</b> › <b>App</b> › <b>Calendario</b> › <b>Account calendario</b> › <b>Aggiungi account</b> › <b>Altro</b> › <b>Aggiungi calendario sottoscritto</b> e incolla il link copiato.</div>`,
  },
  event: {
    title: d => d.id ? 'Appuntamento' : 'Nuovo appuntamento',
    body: d => `
      <div class="label">Titolo</div><input class="input" data-bind="sheet.data.title" value="${esc(d.title || '')}" placeholder="Es. Visita pediatra">
      <div class="row"><div><div class="label">Data</div><input class="input" type="date" data-bind="sheet.data.date" value="${d.date}"></div>
        <div><div class="label">Ora</div><input class="input" type="time" data-bind="sheet.data.time" value="${d.time}" ${d.allDay ? 'disabled' : ''}></div></div>
      <div class="switch"><div class="t">Tutto il giorno</div>${toggle('evAllDay', d.allDay)}</div>
      <div class="label">Chi</div>${seg('sheet.data.who', [['entrambi', 'Entrambi'], ...S.users.map(u => [u.id, esc(u.name)])], d.who)}
      <div class="label">Categoria</div>${seg('sheet.data.category', Object.entries(CATEG), d.category)}
      <div class="label">Promemoria</div>${seg('sheet.data.remind', [[0, 'No'], [15, '15 min'], [30, '30 min'], [60, '1 h'], [1440, '1 giorno']], d.remind)}
      <div class="label">Luogo <small>opzionale</small></div>${placePicker('event')}
      <div class="label">Note</div><textarea class="textarea" data-bind="sheet.data.notes">${esc(d.notes || '')}</textarea>
      <div style="height:14px"></div><button class="btn primary" data-act="saveEvent">${ICONS.check} Salva</button>
      ${d.id ? `<div class="btns"><button class="btn danger" data-act="delEvent" data-id="${d.id}">${ICONS.trash} Elimina</button></div>` : ''}`,
  },
};

// =====================================================================  AZIONI
const A = {
  // login / setup
  async doSetup() {
    const s = ui.setup;
    if (!/^\d{6,12}$/.test(s.pin || '')) return toast('PIN NON VALIDO', 'Scegli un PIN di 6-12 cifre', 'err');
    await api('POST', '/api/setup', { household: s.household, babyName: s.baby, pin: s.pin, players: [{ name: s.p1, pronoun: s.p1p }, { name: s.p2, pronoun: s.p2p }] });
    ui.login = { pin: s.pin };
    const st = await fetch('/api/status').then(r => r.json());
    ui.login.userId = st.users[0].id;
    await showLogin();
    $('#pinInput').value = s.pin;
  },
  pickPlayer(d, el) {
    ui.login.userId = d.id;
    document.querySelectorAll('[data-act="pickPlayer"]').forEach(b => b.classList.toggle('on', b === el));
  },
  async doLogin() {
    try {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ui.login) });
      const j = await r.json();
      if (!r.ok) return showLogin(j.error);
      token = j.token; localStorage.setItem('token', token);
      sfx.unlock(); sfx.newMission();
      S = await api('GET', '/api/state');
      startApp();
    } catch (e) { showLogin(e.message); }
  },
  logout() { if (confirm('Uscire da questo dispositivo?')) logout(); },

  // navigazione
  tab(d) { go(d.tab); if (d.tab === 'mappa') closePopup(); if (d.tab === 'archivio') vaultEnter(); },
  sub(d) { ui.sub = d.sub; renderPanel(false); },
  backList() { go('missioni', 'list'); },
  openMission(d) { openMission(d.id); },
  newMission() { ui.draft = newDraft(); ui.editId = null; ui.pp = {}; go('missioni', 'form', {}); ui.draft = ui.draft || newDraft(); },
  editMission(d) {
    const m = S.missions.find(x => x.id === d.id);
    ui.draft = JSON.parse(JSON.stringify({ subtitle: m.subtitle, title: m.title, details: m.details, type: m.type, reward: m.reward, hearts: m.hearts, urgency: m.urgency, assignee: m.assignee, due: m.due, objectives: m.objectives.length ? m.objectives : [{ id: rid(), text: '', place: null }] }));
    ui.editId = m.id; ui.pp = {};
    const dr = ui.draft; go('missioni', 'form'); ui.draft = dr; ui.editId = m.id; renderPanel(false); syncMarkers();
  },
  template(d) {
    const t = TEMPLATES[d.i], dr = ui.draft;
    Object.assign(dr, { type: t.type, subtitle: t.subtitle, title: t.title, details: t.details || '', reward: t.reward, hearts: t.hearts, urgency: t.urgency || 'normale' });
    dr.objectives[0].text = t.obj;
    if (t.home && S.settings.home) dr.objectives[0].place = { ...S.settings.home };
    renderPanel(true);
    syncMarkers(); draftPopup();
    if (t.cat) A.ppCat({ key: 'obj:' + dr.objectives[0].id, cat: t.cat });
  },
  addObj() { ui.draft.objectives.push({ id: rid(), text: '', place: null }); renderPanel(true); },
  delObj(d) { ui.draft.objectives = ui.draft.objectives.filter(o => o.id !== d.oid); renderPanel(true); syncMarkers(); },
  async saveMission() {
    const dr = ui.draft;
    if (!dr.title.trim()) return toast('MANCA IL TITOLO', 'Dai un nome alla missione', 'err');
    const body = { ...dr, reward: Number(dr.reward) || 0 };
    delete body.dueStr;
    if (ui.editId) { await api('PATCH', '/api/missions/' + ui.editId, body); toast('MISSIONE AGGIORNATA', dr.title); openMission(ui.editId); }
    else {
      const m = await api('POST', '/api/missions', body);
      sfx.newMission();
      toast(m.assignee === S.me ? 'MISSIONE CREATA' : 'MISSIONE CONDIVISA', m.assignee === S.me ? m.title : `${user(m.assignee).name} riceverà la notifica`);
      ui.sub = m.assignee === S.me ? 'perme' : 'assegnate';
      await refresh();
      go('missioni', 'list');
    }
  },
  async complete(d) {
    const m = await api('POST', `/api/missions/${d.id}/complete`);
    showPassed({ title: m.title, reward: m.createdBy !== m.assignee ? m.reward : 0, hearts: m.hearts, who: user(m.createdBy).name });
    closePopup();
    await refresh();
    if (ui.tab !== 'mappa') go('missioni', 'list');
  },
  async cancelMission(d) {
    const m = S.missions.find(x => x.id === d.id);
    const mine = m.createdBy === S.me;
    if (!confirm(mine ? 'Annullare la missione?' : 'Rifiutare la missione?')) return;
    await api('POST', `/api/missions/${d.id}/cancel`);
    if (!mine) showPassed({ title: m.title, fail: true });
    await refresh(); go('missioni', 'list');
  },
  async deleteMission(d) { if (!confirm('Eliminare definitivamente?')) return; await api('DELETE', '/api/missions/' + d.id); await refresh(); go('missioni', 'list'); },
  async toggleObj(d) {
    const m = await api('POST', `/api/missions/${d.id}/objectives/${d.oid}`);
    Object.assign(S.missions.find(x => x.id === m.id), m);
    renderPanel(true); syncMarkers();
    if (m.assignee === S.me && m.objectives.every(o => o.done) && confirm('Tutti gli obiettivi completati. Chiudere la missione?')) A.complete({ id: m.id });
  },
  flyTo(d, el, ev) {
    ev?.stopPropagation();
    if (innerWidth < 900) go('mappa');
    map.flyTo({ center: [Number(d.lng), Number(d.lat)], zoom: 16 });
    if (d.mid) setTimeout(() => openPopup(d.mid), 600);
  },
  closeOverlay() { $('#overlay').innerHTML = ''; },

  // generici
  seg(d) {
    let v = d.val;
    if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    setPath(ui, d.path, v);
    if (d.after && AFTER[d.after]) AFTER[d.after]();
    if (d.path.startsWith('sheet.')) renderSheet(); else renderPanel(true);
  },

  // place picker
  async ppCat(d) {
    const st = ui.pp[d.key] = ui.pp[d.key] || {};
    if (st.cat === d.cat) { st.cat = null; st.res = null; rerenderPickerHost(); return; }
    st.cat = d.cat; st.loading = true; rerenderPickerHost();
    const c = mapCenter();
    try { st.res = await nearby(d.cat, refPos() || c); } catch { st.res = []; toast('RICERCA NON RIUSCITA', 'Il servizio mappe non risponde, riprova tra poco', 'err'); }
    st.loading = false; renderPP(d.key);
  },
  ppChoose(d) { const r = ui.pp[d.key].res[d.i]; setPickPlace(d.key, { lat: r.lat, lng: r.lng, label: r.label + (r.sub && r.sub !== r.label && !CATS_LABELS.includes(r.sub) ? ', ' + r.sub : '') }); },
  ppSaved(d) {
    const p = d.id === 'home' ? S.settings.home : S.places.find(x => x.id === d.id);
    setPickPlace(d.key, { lat: p.lat, lng: p.lng, label: d.id === 'home' ? 'Casa' : p.name });
  },
  async ppHere(d) { const p = ui.pos; setPickPlace(d.key, { lat: p.lat, lng: p.lng, label: await reverse(p) }); },
  ppClear(d) { setPickPlace(d.key, null); },
  ppMap(d) { startMapPick(d.key); },
  async pickConfirm() {
    const c = map.getCenter();
    const p = { lat: c.lat, lng: c.lng };
    const key = ui.mapPick;
    endMapPick();
    setPickPlace(key, { ...p, label: await reverse(p) });
  },
  pickCancel() { endMapPick(); },
  savePlace(d) { const p = getPickPlace(d.key); openSheet('place', { name: p.label.split(',')[0], type: 'pin', place: { ...p } }); },

  // calendario
  calSel(d) { ui.cal.sel = d.k; renderPanel(true); },
  calMove(d) { const m = new Date(ui.cal.month); m.setMonth(m.getMonth() + Number(d.d)); ui.cal.month = m.getTime(); renderPanel(true); },
  newEvent() { const t = new Date(); t.setHours(t.getHours() + 1, 0, 0, 0); openSheet('event', { title: '', date: ui.cal.sel, time: `${String(t.getHours()).padStart(2, '0')}:00`, allDay: false, who: 'entrambi', category: 'generale', remind: 30, place: null, notes: '' }); },
  editEvent(d, el, ev) {
    if (ev.target.closest('[data-act="flyTo"]')) return;
    const e = S.events.find(x => x.id === d.id);
    openSheet('event', { ...e, date: dayKey(e.start), time: fmtTime(e.start), place: e.place ? { ...e.place } : null });
  },
  extEvent(d) { const e = ui.extMap?.[d.id]; if (e) openSheet('extEvent', { ...e }); },
  async saveCalendar() {
    const d = ui.sheet.data;
    if (!d.url) return toast('MANCA IL LINK', 'Incolla il link del calendario', 'err');
    toast('COLLEGAMENTO…', 'Sto leggendo il calendario');
    const c = await api('POST', '/api/calendars', d);
    toast('CALENDARIO COLLEGATO', `${c.name} · ${c.count} eventi`);
    closeSheet(); await refresh(); renderPanel(true);
  },
  async delCalendar(d) { if (!confirm('Scollegare questo calendario? (Su iPhone non cambia nulla)')) return; await api('DELETE', '/api/calendars/' + d.id); await refresh(); },
  async syncCalendars() { await api('POST', '/api/calendars/sync'); await refresh(); toast('CALENDARI AGGIORNATI'); },
  async copyIcs() { try { await navigator.clipboard.writeText(icsUrl()); toast('LINK COPIATO'); } catch { prompt('Copia questo link:', icsUrl()); } },
  evAllDay() { ui.sheet.data.allDay = !ui.sheet.data.allDay; renderSheet(); },
  async saveEvent() {
    const d = ui.sheet.data;
    const start = new Date(`${d.date}T${d.allDay ? '09:00' : d.time || '09:00'}`).getTime();
    const body = { title: d.title, start, allDay: d.allDay, who: d.who, category: d.category, remind: d.remind, place: d.place, notes: d.notes };
    if (d.id) await api('PATCH', '/api/events/' + d.id, body); else await api('POST', '/api/events', body);
    toast(d.id ? 'APPUNTAMENTO AGGIORNATO' : 'APPUNTAMENTO SALVATO', `${d.title} · ${fmtWhen(start)}`);
    ui.cal.sel = d.date;
    closeSheet(); await refresh(); renderPanel(true);
  },
  async delEvent(d) { if (!confirm('Eliminare l’appuntamento?')) return; await api('DELETE', '/api/events/' + d.id); closeSheet(); await refresh(); renderPanel(true); },

  // bimba
  sheet(d) {
    const t = now5();
    if (d.type === 'feed') { const l = S.feeds[0]; openSheet('feed', { kind: l?.kind || 'biberon', amount: l?.amount || 120, unit: 'ml', side: '', minutes: 0, food: '', time: t, notes: '' }); }
    else if (d.type === 'med') { const mt = S.medTypes.find(x => x.id === d.med) || S.medTypes[0]; openSheet('med', medData(mt, t)); }
    else if (d.type === 'diaper') openSheet('diaper', { kind: 'pipì', time: t, notes: '' });
    else if (d.type === 'sleep') openSheet('sleep', { open: (S.sleeps || []).find(x => !x.end) || null });
    else if (d.type === 'medtype') openSheet('medtype', { name: '', dose: '', unit: 'ml', intervalH: 6 });
    else if (d.type === 'transfer') openSheet('transfer', { amount: 500, note: '' });
    else if (d.type === 'reward') openSheet('reward', { title: '', price: 3000 });
    else if (d.type === 'calendar') openSheet('calendar', { name: 'Famiglia', url: '', color: '#7ad3f0' });
    else if (d.type === 'icsfeed') openSheet('icsfeed', {});
    else if (d.type === 'place') openSheet('place', { name: '', type: 'pin', place: null });
  },
  pickMed(d) { const mt = S.medTypes.find(x => x.id === d.id); const cur = ui.sheet.data; ui.sheet.data = { ...medData(mt, cur.time), notes: cur.notes }; renderSheet(); },
  async saveBaby(d) {
    const x = { ...ui.sheet.data, ts: fromLocalInput(ui.sheet.data.time) || Date.now() };
    if (d.col === 'feeds') x.unit = x.kind === 'pappa' ? 'g' : 'ml';
    if (d.col === 'meds' && !x.name) return toast('MANCA IL NOME', '', 'err');
    await api('POST', '/api/baby/' + d.col, x);
    toast('REGISTRATO', { feeds: 'Pasto', meds: 'Medicina', diapers: 'Pannolino' }[d.col] + ' · ' + fmtTime(x.ts));
    closeSheet(); await refresh(); renderPanel(true);
  },
  async delBaby(d) { if (!confirm('Eliminare questa voce?')) return; await api('DELETE', `/api/baby/${d.col}/${d.id}`); if (ui.sheet) closeSheet(); await refresh(); },
  async sleepStart() { await startSleep(Date.now()); },
  async sleepAgo(d) { await startSleep(Date.now() - Number(d.m) * 60000); },
  async sleepFrom() {
    const m = /^(\d{1,2}):(\d{2})/.exec(ui.sheet.data.from || '');
    if (!m) return toast('SCEGLI L’ORA', 'Indica quando si è addormentata', 'err');
    const t = new Date(); t.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (t.getTime() > Date.now() + 60000) t.setDate(t.getDate() - 1); // es. ora 00:20, inizio 23:40 di ieri
    if (Date.now() - t.getTime() > 14 * 3600000) return toast('ORARIO NON VALIDO', 'Quell’ora è nel futuro', 'err');
    await startSleep(Math.min(t.getTime(), Date.now()));
  },
  async sleepEnd() {
    const s = await api('POST', '/api/sleep/end', { ts: Date.now() });
    toast('SVEGLIA!', `Ha dormito ${dur(s.end - s.ts)} (${fmtTime(s.ts)}–${fmtTime(s.end)})`);
    if (ui.sheet) closeSheet(); await refresh(); renderPanel(true);
  },
  sleepManual() { const t = Date.now(); ui.sheet.data = { manual: true, start: toLocalInput(t - 3600000), end: toLocalInput(t), notes: '' }; renderSheet(); },
  editSleep(d, ev) {
    if (ev?.target?.closest('.del')) return;
    const x = S.sleeps.find(y => y.id === d.id); if (!x) return;
    openSheet('sleep', { id: x.id, start: toLocalInput(x.ts), end: x.end ? toLocalInput(x.end) : '', notes: x.notes || '' });
  },
  async saveSleep() {
    const d = ui.sheet.data, ts = fromLocalInput(d.start), end = fromLocalInput(d.end);
    if (!ts) return toast('MANCA L’INIZIO', '', 'err');
    if (end && end <= ts) return toast('ORARI NON VALIDI', 'La fine deve essere dopo l’inizio', 'err');
    if (d.id) await api('PATCH', '/api/baby/sleeps/' + d.id, { ts, end: end || null, notes: d.notes });
    else await api('POST', '/api/baby/sleeps', { ts, end, notes: d.notes });
    toast('SALVATO', end ? `Pisolino di ${dur(end - ts)}` : 'Pisolino in corso');
    closeSheet(); await refresh(); renderPanel(true);
  },
  logAll() { ui.logAll = true; renderPanel(true); },
  toggleCmp() { ui.cmpOpen = !ui.cmpOpen; renderPanel(true); },
  cmpRange(d) { ui.cmp.range = d.v; renderPanel(true); },
  cmpMetric(d) { ui.cmp.metric = d.v; renderPanel(true); },
  cmpDay(d) { const v = Number(d.v), l = ui.cmp.days; ui.cmp.days = l.includes(v) ? l.filter(x => x !== v) : [...l, v]; renderPanel(true); },
  async saveMedType() {
    const d = ui.sheet.data;
    if (!d.name) return toast('MANCA IL NOME', '', 'err');
    await api('POST', '/api/medtypes', d);
    await refresh(); openSheet('medtype', { name: '', dose: '', unit: 'ml', intervalH: 6 });
  },
  async delMedType(d) { if (!confirm('Rimuovere questa medicina dall’elenco?')) return; await api('DELETE', '/api/medtypes/' + d.id); await refresh(); renderSheet(); },

  // banca
  async doTransfer() {
    const d = ui.sheet.data;
    await api('POST', '/api/transfer', { amount: d.amount, note: d.note });
    sfx.cash(); toast('BONIFICO INVIATO', `${money(d.amount)} a ${partner().name}`);
    closeSheet(); await refresh(); renderPanel(true);
  },
  async buy(d) {
    const r = S.rewards.find(x => x.id === d.id);
    if (!confirm(`Comprare "${r.title}" per ${money(r.price)}?`)) return;
    await api('POST', `/api/rewards/${d.id}/buy`);
    sfx.cash(); toast('ACQUISTO COMPLETATO', `${r.title} · ${r.by ? user(r.by).name : partner().name} è stato avvisato`);
    await refresh();
  },
  async saveReward() { const d = ui.sheet.data; if (!d.title) return; await api('POST', '/api/rewards', d); closeSheet(); await refresh(); },
  async delReward(d) { if (!confirm('Rimuovere il premio?')) return; await api('DELETE', '/api/rewards/' + d.id); await refresh(); },

  // profilo
  async enablePush() { await enablePush(); renderPanel(true); },
  nav(d) {
    const p = { lat: Number(d.lat), lng: Number(d.lng) };
    const app = localStorage.getItem('navApp');
    if (NAV_APPS[app]) { openExt(navUrl(p, app)); return; }
    ui.navRemember = ui.navRemember ?? true;
    openSheet('nav', { p });
  },
  navGo(d) {
    if (ui.navRemember) { localStorage.setItem('navApp', d.app); toast('NAVIGATORE SALVATO', NAV_APPS[d.app].label + ' · puoi cambiarlo in Profilo'); }
    const p = ui.sheet.data.p; closeSheet();
    openExt(navUrl(p, d.app));
  },
  navRemember() { ui.navRemember = !ui.navRemember; renderSheet(); },
  setNavApp(d) { if (d.app === 'ask') localStorage.removeItem('navApp'); else localStorage.setItem('navApp', d.app); renderPanel(true); },
  // archivio
  vSetupOpen() { openSheet('vsetup', { step: 1, p1: '', p2: '', ack: false }); },
  vAck() { ui.sheet.data.ack = !ui.sheet.data.ack; renderSheet(); },
  async vSetup() {
    const d = ui.sheet.data;
    if ((d.p1 || '').length < 10 || VX.strength(d.p1).score < 2) return toast('FRASE TROPPO DEBOLE', 'Almeno 10 caratteri: meglio 4 parole a caso', 'err');
    if (d.p1 !== d.p2) return toast('LE FRASI NON COINCIDONO', '', 'err');
    if (!d.ack) return toast('CONFERMA', 'Spunta "Ho capito" per proseguire', 'err');
    d.busy = 'Genero le chiavi…'; renderSheet();
    try {
      const mk = VX.rand(32), rec = VX.recoveryCode();
      const kdf = { salt: VX.b64e(VX.rand(16)), iter: VX.KDF_ITER }, rk = { salt: VX.b64e(VX.rand(16)), iter: 200000 };
      const a = await VX.deriveSecret(d.p1, kdf.salt, kdf.iter), b = await VX.deriveSecret(VX.normRec(rec), rk.salt, rk.iter);
      const r = await api('POST', '/api/vault/setup', { kdf, wrapped: await VX.wrap(a.kek, mk), authKey: a.authKey, rec: { ...rk, wrapped: await VX.wrap(b.kek, mk), authKey: b.authKey } });
      await VX.setMaster(mk); mk.fill(0);
      VS.vtoken = r.vtoken; VS.docs = []; VS.log = []; VS.usage = { used: 0, cap: 1 };
      ui.sheet.data = { step: 2, rec, saved: false };
      renderSheet();
      vaultEnter(); loadDocs().catch(() => {});
    } catch (e) { d.busy = ''; renderSheet(); }
  },
  vRecSaved() { ui.sheet.data.saved = !ui.sheet.data.saved; renderSheet(); },
  async vCopyRec() { try { await navigator.clipboard.writeText(ui.sheet.data.rec); toast('COPIATO', 'Incollalo in un posto sicuro, non in chat'); } catch { toast('COPIA NON RIUSCITA', 'Scrivilo a mano', 'err'); } },
  vSetupDone() { closeSheet(); toast('ARCHIVIO PRONTO', VX.passkeySupported() ? 'Da "Sicurezza archivio" puoi attivare Face ID' : ''); renderPanel(true); },
  async vUnlock() {
    const pass = $('#vPass')?.value || '';
    if (!pass) return;
    VS.busy = 'Verifica…'; VS.err = ''; renderPanel(true);
    try {
      const { kdf } = VS.info;
      const k = await VX.deriveSecret(pass, kdf.salt, kdf.iter);
      const r = await fetch('/api/vault/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ method: 'pass', authKey: k.authKey }) });
      const j = await r.json();
      if (!r.ok) { VS.err = j.error; if (j.wait) VS.info.wait = j.wait; sfx.fail?.(); }
      else await afterUnlock(k.kek, j);
    } catch (e) { VS.err = 'Errore: ' + e.message; }
    VS.busy = ''; renderPanel(true);
  },
  async vUnlockDev() {
    const dev = VS.info.devices.find(d => d.id === localStorage.getItem('vaultDev'));
    if (!dev) return;
    VS.busy = 'Face ID…'; VS.err = ''; renderPanel(true);
    try {
      const k = await VX.passkeyUnlock(dev);
      const r = await fetch('/api/vault/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ method: 'dev', devId: dev.id, authKey: k.authKey }) });
      const j = await r.json();
      if (!r.ok) VS.err = j.error; else await afterUnlock(k.kek, j);
    } catch (e) { VS.err = e.name === 'NotAllowedError' ? 'Face ID annullato' : e.message; }
    VS.busy = ''; renderPanel(true);
  },
  vRecOpen() { openSheet('vrec', { code: '' }); },
  async vUnlockRec() {
    const d = ui.sheet.data, code = VX.normRec(d.code);
    if (code.length !== 20) return toast('CODICE NON VALIDO', 'Sono 20 caratteri', 'err');
    d.busy = 'Verifica…'; renderSheet();
    try {
      const k = await VX.deriveSecret(code, VS.info.rec.salt, VS.info.rec.iter);
      const r = await fetch('/api/vault/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ method: 'rec', authKey: k.authKey }) });
      const j = await r.json();
      if (!r.ok) { d.busy = ''; renderSheet(); return toast('CODICE ERRATO', j.error, 'err'); }
      await afterUnlock(k.kek, j);
      closeSheet(); ui.vSecOpen = true; renderPanel(true);
      toast('ARCHIVIO APERTO', 'Ora imposta una nuova frase da "Cambia frase"');
    } catch (e) { d.busy = ''; renderSheet(); }
  },
  vTrash(d) { VS.trashView = !!d.on; VS.sel = null; renderPanel(true); },
  async vRestore(d) {
    // ripristina anche le cartelle madri eliminate (e, per una cartella, il suo contenuto eliminato)
    const folders = new Set(), docs = new Set();
    const addChain = fid => { let guard = 0; while (fid && !fById(fid) && guard++ < 50) { const f = VS.ftrash.find(x => x.id === fid); if (!f) break; folders.add(f.id); fid = f.parent; } };
    if (d.kind === 'doc') { docs.add(d.id); addChain(VS.trash.find(x => x.id === d.id)?.m.folder); }
    else {
      addChain(d.id);
      // insieme alla cartella torna solo ciò che è stato eliminato con lei (stesso momento)
      const at = VS.ftrash.find(x => x.id === d.id)?.del || 0, same = t => Math.abs((t || 0) - at) < 120000;
      const sub = new Set([d.id]); let grew = true;
      while (grew) { grew = false; for (const f of VS.ftrash) if (!sub.has(f.id) && sub.has(f.parent) && same(f.del)) { sub.add(f.id); grew = true; } }
      sub.forEach(id => folders.add(id));
      for (const x of VS.trash) if (sub.has(x.m.folder) && same(x.del)) docs.add(x.id);
    }
    const r = await vaultApi('POST', '/api/vault/restore', { docs: [...docs], folders: [...folders] });
    await loadDocs(); renderPanel(true);
    toast('RIPRISTINATO', `${r.docs} documenti${r.folders ? `, ${r.folders} cartelle` : ''}`);
  },
  async vPurge(d) {
    if (!confirm('Eliminare per sempre questo documento? Non si potrà più recuperare.')) return;
    await vaultApi('POST', '/api/vault/purge', { docs: [d.id] });
    await loadDocs(); renderPanel(true);
  },
  async vTrashEmpty() {
    if (!confirm('Svuotare il cestino? I documenti verranno eliminati per sempre.')) return;
    const r = await vaultApi('POST', '/api/vault/purge', { all: true });
    await loadDocs(); renderPanel(true); toast('CESTINO SVUOTATO', `${r.deleted} documenti eliminati`);
  },
  vResetOpen() { openSheet('vreset', { pin: '' }); },
  vLock() { lockVault('Chiuso'); },
  async vReset() {
    const open = VX.isOpen();
    if (!confirm(open ? 'Eliminare subito e per sempre tutti i documenti dell’archivio?' : 'Programmare l’eliminazione dell’archivio tra 72 ore?')) return;
    const r = await fetch('/api/vault/reset', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...(VS.vtoken ? { 'X-Vault': VS.vtoken } : {}) }, body: JSON.stringify({ pin: ui.sheet.data.pin }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast('ERRORE', j.error || 'Errore', 'err');
    if (j.done) { VX.closeMaster(); VS.vtoken = null; VS.docs = null; VS.folders = []; localStorage.removeItem('vaultDev'); closeSheet(); await vaultEnter(); return toast('ARCHIVIO ELIMINATO', ''); }
    closeSheet(); await vaultEnter(); toast('AZZERAMENTO PROGRAMMATO', 'Tra 72 ore. Potete annullarlo fino ad allora.');
  },
  async vResetCancel() {
    await api('POST', '/api/vault/reset/cancel');
    await vaultEnter(); toast('ANNULLATO', 'L’archivio non verrà eliminato');
  },
  vOpen(d) { if (ui.sheet) closeSheet(); openViewer(d.id); },
  vOpenText(d) { closeSheet(); openViewer(d.id, true); },
  vViewTab(d) {
    const v = $('#viewer'); if (!v) return;
    v.querySelectorAll('.vw-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === d.t));
    v.querySelector('.vw-body').hidden = d.t === 'txt'; v.querySelector('.vw-text').hidden = d.t !== 'txt';
    const doc = VS.docs.find(x => x.id === VS.view?.id); if (doc && d.t === 'txt') fillViewerText(doc);
  },
  async vCopyText() { const doc = VS.docs.find(x => x.id === VS.view?.id); try { await navigator.clipboard.writeText(doc?.text || ''); toast('COPIATO', 'Testo negli appunti'); } catch {} },
  vGo(d) { VS.cur = d.id || ''; VS.q = ''; if (ui.vs) ui.vs.q = ''; if (ui.sheet) closeSheet(); renderPanel(false); },
  vSort(d) { VS.sort = d.s; localStorage.setItem('vSort', d.s); renderPanel(true); },
  vSelToggle() { VS.sel = VS.sel ? null : new Set(); renderPanel(true); },
  vSelItem(d) { const k = (d.kind === 'folder' ? 'f:' : 'd:') + d.id; VS.sel.has(k) ? VS.sel.delete(k) : VS.sel.add(k); renderPanel(true); },
  vSelAll() {
    const all = [...subFolders(VS.cur).map(f => 'f:' + f.id), ...docsIn(VS.cur).map(x => 'd:' + x.id)];
    VS.sel = VS.sel.size === all.length ? new Set() : new Set(all); renderPanel(true);
  },
  vSelMove() { const items = [...VS.sel].map(k => ({ kind: k[0] === 'f' ? 'folder' : 'doc', id: k.slice(2) })); openSheet('vmove', { items, target: VS.cur, open: folderPath(VS.cur).map(f => f.id) }); },
  vSelDel() { const items = [...VS.sel].map(k => ({ kind: k[0] === 'f' ? 'folder' : 'doc', id: k.slice(2) })); openSheet('vdelete', { items }); },
  vMenu(d) { openSheet('vmenu', { kind: d.kind, id: d.id, inviewer: !!d.inviewer }); },
  vNewFolder(d) { openSheet('vrename', { kind: 'new', parent: d.parent ?? VS.cur, name: '' }); setTimeout(() => $('#vName')?.focus(), 50); },
  vRenameOpen(d) {
    const name = d.kind === 'folder' ? fById(d.id)?.name : VS.docs.find(x => x.id === d.id)?.m.title;
    openSheet('vrename', { kind: d.kind, id: d.id, name }); setTimeout(() => { const i = $('#vName'); i?.focus(); i?.select(); }, 50);
  },
  async vRenameSave() {
    const d = ui.sheet.data, name = (d.name || '').trim();
    if (!name) return toast('MANCA IL NOME', '', 'err');
    if (d.kind === 'new') {
      const id = await createFolder(name, d.parent);
      if (d.back) { const b = d.back; b.target = id; b.open = [...new Set([...b.open, d.parent, ...folderPath(id).map(f => f.id)])]; return openSheet('vmove', b); }
      closeSheet(); toast('CARTELLA CREATA', name);
    } else if (d.kind === 'folder') { const f = fById(d.id); f.name = name; await saveFolder(f); closeSheet(); toast('RINOMINATA', name); }
    else { const doc = VS.docs.find(x => x.id === d.id); doc.m = { ...doc.m, title: name }; await vaultApi('PATCH', '/api/vault/docs/' + doc.id, { meta: await VX.encMeta(doc.m, doc.id) }); closeSheet(); toast('RINOMINATO', name); }
    renderPanel(true);
  },
  vMoveOne(d) {
    const it = d.kind === 'folder' ? fById(d.id) : VS.docs.find(x => x.id === d.id);
    const from = d.kind === 'folder' ? it.parent || '' : it.m.folder || '';
    openSheet('vmove', { items: [{ kind: d.kind, id: d.id }], target: from, open: folderPath(from).map(f => f.id) });
  },
  vTreeOpen(d) { const o = ui.sheet.data.open; const i = o.indexOf(d.id); i >= 0 ? o.splice(i, 1) : o.push(d.id); renderSheet(); },
  vTreePick(d) { ui.sheet.data.target = d.id; if (d.id && !ui.sheet.data.open.includes(d.id)) ui.sheet.data.open.push(d.id); renderSheet(); },
  vTreeNew() { const b = ui.sheet.data; openSheet('vrename', { kind: 'new', parent: b.target, name: '', back: b }); setTimeout(() => $('#vName')?.focus(), 50); },
  async vMoveDo() {
    const d = ui.sheet.data;
    if (d.pick) { const b = d.pick; b.folder = d.target; return openSheet('vdoc', b); }
    const n = await moveItems(d.items, d.target);
    VS.sel = null; closeSheet(); closeViewer(); renderPanel(true);
    toast('SPOSTATO', `${n} ${n === 1 ? 'elemento' : 'elementi'} in ${pathTxt(d.target) || 'Archivio'}`);
  },
  vDelOpen(d) { openSheet('vdelete', { items: [{ kind: d.kind, id: d.id }] }); },
  async vDelDo(d) {
    const r = await deleteItems(ui.sheet.data.items, !!d.keep);
    VS.sel = null; closeSheet(); closeViewer(); renderPanel(true);
    toast('ELIMINATO', [r.docs ? `${r.docs} documenti` : '', r.folders ? `${r.folders} cartelle` : ''].filter(Boolean).join(' · '));
  },
  async vSuggested() {
    const names = ['Bollette', 'Buste paga', 'Preventivi', 'Casa', 'Assicurazioni', 'Auto', 'Salute', 'Tasse e banca', S.settings.babyName || 'Bimba', 'Documenti personali'];
    const folders = [];
    for (const name of names) { const id = VX.randHex(16), f = { name, parent: '' }; folders.push({ id, meta: await VX.encFolder(f, id) }); VS.folders.push({ id, by: S.me, ts: Date.now(), ...f }); }
    await vaultBatch({ folders }); renderPanel(true); toast('CARTELLE CREATE', 'Rinominale, spostale o eliminale come vuoi');
  },
  vUploadOpen() { openSheet('vupload', {}); },
  vProgStop() { ui.sheet.data.stop = true; },
  vEdit(d) {
    const doc = VS.docs.find(x => x.id === d.id); if (!doc) return;
    closeViewer();
    openSheet('vdoc', { editId: doc.id, ...doc.m, folder: doc.m.folder || '' });
  },
  vDocFolder() { const b = ui.sheet.data; openSheet('vmove', { pick: b, items: [], target: b.folder || '', open: folderPath(b.folder).map(f => f.id) }); },
  vPickCat(d) { ui.sheet.data.cat = d.cat; renderSheet(); },
  async vDocSave() {
    const d = ui.sheet.data;
    if (!(d.title || '').trim()) return toast('MANCA IL TITOLO', '', 'err');
    try {
      if (d.editId) {
        const doc = VS.docs.find(x => x.id === d.editId);
        const m = { ...doc.m, title: d.title.trim(), cat: d.cat, date: d.date, amount: d.amount, due: d.due, notes: d.notes, folder: d.folder || '' };
        await vaultApi('PATCH', '/api/vault/docs/' + doc.id, { meta: await VX.encMeta(m, doc.id) });
        doc.m = m;
      } else {
        await storeDoc({ bytes: d.bytes, name: d.name, mime: d.mime, text: d.text, meta: { title: d.title.trim(), cat: d.cat, date: d.date, amount: d.amount, due: d.due, notes: d.notes, folder: d.folder || '', ...(d.pages ? { pages: d.pages } : {}) }, onStep: s => { d.busy = s; renderSheet(); } });
        d.bytes = null;
        if (d.folder !== VS.cur) VS.cur = d.folder || '';
        runIndexQueue();
      }
      closeSheet(); renderPanel(true); toast('ARCHIVIATO', `${d.title} · cifrato`);
    } catch (e) { d.busy = ''; renderSheet(); }
  },
  // scanner
  vCropFull() { const d = ui.sheet.data, pg = d.pages[d.ci]; pg.quad = [[0, 0], [pg.srcW, 0], [pg.srcW, pg.srcH], [0, pg.srcH]]; drawCrop(pg); },
  async vCropAuto() { const d = ui.sheet.data, pg = d.pages[d.ci]; let src = await VX.loadSource(pg.file); if (pg.rot) src = VX.rotateCanvas(src, pg.rot); pg.quad = VX.detectQuad(src); src.width = 0; drawCrop(pg); },
  async vCropRot() {
    const d = ui.sheet.data, pg = d.pages[d.ci]; d.working = 'Ruoto…'; renderSheet();
    pg.rot = (pg.rot + 90) % 360;
    let src = await VX.loadSource(pg.file); src = VX.rotateCanvas(src, pg.rot);
    pg.srcW = src.width; pg.srcH = src.height; pg.srcThumb = srcPreview(src); pg.quad = VX.detectQuad(src); src.width = 0;
    d.working = ''; renderSheet();
  },
  vCropCancel() {
    const d = ui.sheet.data, pg = d.pages[d.ci];
    if (pg.isNew) d.pages.splice(d.ci, 1); else if (pg.oldQuad) { pg.quad = pg.oldQuad; pg.rot = pg.oldRot; }
    d.step = 'pages'; if (!d.pages.length) return closeSheet(); renderSheet();
  },
  async vCropOk() {
    const d = ui.sheet.data, pg = d.pages[d.ci];
    d.working = 'Raddrizzo e pulisco il foglio…'; renderSheet();
    pg.isNew = false; pg.raw = null; pg.outRot = 0;
    await scanProcess(pg, d.mode);
    d.working = ''; d.step = 'pages'; renderSheet();
  },
  vCropEdit(d) {
    const s = ui.sheet.data, pg = s.pages[d.i];
    pg.oldQuad = pg.quad.map(p => [...p]); pg.oldRot = pg.rot;
    s.ci = +d.i; s.step = 'crop'; renderSheet();
  },
  async vRot(d) { const s = ui.sheet.data, p = s.pages[d.i]; p.outRot = ((p.outRot || 0) + 90) % 360; s.working = 'Ruoto…'; renderSheet(); await scanProcess(p, s.mode); s.working = ''; renderSheet(); },
  vPageMove(d) { const p = ui.sheet.data.pages; const i = +d.i; if (i > 0) [p[i - 1], p[i]] = [p[i], p[i - 1]]; renderSheet(); },
  vDelPage(d) { ui.sheet.data.pages.splice(d.i, 1); if (!ui.sheet.data.pages.length) return closeSheet(); renderSheet(); },
  async vScanMode(d) {
    const s = ui.sheet.data; if (s.mode === d.m) return;
    s.mode = d.m; localStorage.setItem('vScanMode', d.m);
    for (let i = 0; i < s.pages.length; i++) { s.working = `Applico lo stile ${i + 1}/${s.pages.length}…`; renderSheet(); await scanProcess(s.pages[i], s.mode); }
    s.working = ''; renderSheet();
  },
  async vScanDone() {
    const s = ui.sheet.data, pages = [];
    let text = '';
    try {
      for (let i = 0; i < s.pages.length; i++) {
        const p = s.pages[i];
        s.working = `Leggo il testo · pagina ${i + 1}/${s.pages.length}${i === 0 && !VS.ocrReady ? ' (la prima volta serve qualche secondo in più)' : ''}`; renderSheet();
        const c = await VX.loadSource(new Blob([p.jpeg], { type: 'image/jpeg' }), 4000);
        let r = { text: '', lines: [] };
        try { r = await VX.ocr(c); VS.ocrReady = true; } catch (e) { console.warn('ocr', e); }
        c.width = c.height = 0;
        text += r.text + '\n\n';
        pages.push({ jpeg: p.jpeg, w: p.w, h: p.h, lines: r.lines });
      }
    } catch (e) { s.working = ''; renderSheet(); return toast('ERRORE', e.message, 'err'); }
    const g = guessFromText(text), day = todayStr(), folder = VS.cur || '';
    const title = g.title || (text.trim().split('\n').map(x => x.trim()).find(x => x.length > 6 && x.length < 60) || `Scansione ${fmtDate(day)}`);
    openSheet('vdoc', { bytes: VX.makePdf(pages, title), name: `${title.replace(/[\\/:*?"<>|]+/g, '-')}.pdf`, mime: 'application/pdf', pages: pages.length, text,
      title, cat: catForFolder(fById(folder)) || g.cat, date: g.date || day, amount: g.amount, due: '', notes: '', folder });
  },
  vSecToggle() { ui.vSecOpen = !ui.vSecOpen; renderPanel(true); },
  vClose() { closeViewer(); },
  async vShare(d) {
    const doc = VS.docs.find(x => x.id === d.id), bytes = VS.view?.bytes;
    if (!doc || !bytes) return toast('ATTENDI', 'Il documento si sta ancora decifrando');
    const active = /html|svg|xml|javascript/i.test(doc.m.mime || '') || /\.(html?|svg|xhtml|xml|js|mjs)$/i.test(doc.m.name || '');
    const name = doc.m.name || 'documento', file = new File([bytes], name, { type: active ? 'application/octet-stream' : (doc.m.mime || 'application/octet-stream') });
    if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch {} return; }
    const url = URL.createObjectURL(file), a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  },
  vPickCat(d) { ui.sheet.data.cat = d.cat; renderSheet(); },
  async vDevOn() {
    try {
      const r = await VX.passkeyCreate(me().name);
      const name = (isIOS() ? 'iPhone' : 'Dispositivo') + ' di ' + me().name;
      const j = await vaultApi('POST', '/api/vault/devices', { name, ...r });
      localStorage.setItem('vaultDev', j.id);
      await vaultEnter(); await loadDocs(); renderPanel(true);
      toast('FACE ID ATTIVO', 'La prossima volta apri l’archivio col viso');
    } catch (e) { if (e.message !== 'bloccato') toast('FACE ID NON ATTIVATO', e.name === 'NotAllowedError' ? 'Operazione annullata' : e.message, 'err', 6000); }
  },
  async vDevOff(d) {
    if (!confirm('Disattivare Face ID per l’archivio su questo dispositivo?')) return;
    await api('DELETE', '/api/vault/devices/' + d.id);
    if (localStorage.getItem('vaultDev') === d.id) localStorage.removeItem('vaultDev');
    await vaultEnter();
  },
  vPassOpen() { openSheet('vpass', { old: '', p1: '', p2: '' }); },
  async vPassSave() {
    const d = ui.sheet.data;
    if ((d.p1 || '').length < 10 || VX.strength(d.p1).score < 2) return toast('FRASE TROPPO DEBOLE', 'Almeno 10 caratteri: meglio 4 parole a caso', 'err');
    if (d.p1 !== d.p2) return toast('LE FRASI NON COINCIDONO', '', 'err');
    d.busy = 'Verifica…'; renderSheet();
    try {
      const o = await VX.deriveSecret(d.old || '', VS.info.kdf.salt, VS.info.kdf.iter);
      const r = await fetch('/api/vault/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ method: 'pass', authKey: o.authKey }) });
      if (!r.ok) { d.busy = ''; renderSheet(); return toast('FRASE ATTUALE ERRATA', (await r.json()).error, 'err'); }
      const kdf = { salt: VX.b64e(VX.rand(16)), iter: VX.KDF_ITER };
      const n = await VX.deriveSecret(d.p1, kdf.salt, kdf.iter);
      await vaultApi('POST', '/api/vault/passphrase', { kdf, wrapped: await VX.wrap(n.kek, VX.masterRaw()), authKey: n.authKey });
      VS.info.kdf = kdf; closeSheet(); toast('FRASE CAMBIATA', `Dilla a ${partner().name} di persona`);
    } catch (e) { d.busy = ''; renderSheet(); }
  },
  async vNewRec() {
    if (!confirm('Generare un nuovo codice di recupero? Quello vecchio smetterà di funzionare.')) return;
    const rec = VX.recoveryCode(), rk = { salt: VX.b64e(VX.rand(16)), iter: 200000 };
    const b = await VX.deriveSecret(VX.normRec(rec), rk.salt, rk.iter);
    await vaultApi('POST', '/api/vault/recovery', { ...rk, wrapped: await VX.wrap(b.kek, VX.masterRaw()), authKey: b.authKey });
    VS.info.rec = rk;
    openSheet('vsetup', { step: 2, rec, saved: false });
  },

  // sicurezza app
  pinOpen() { openSheet('pin', { old: '', p1: '', p2: '' }); },
  async sessOpen() { openSheet('sessions', {}); const list = await api('GET', '/api/sessions'); if (ui.sheet?.type === 'sessions') { ui.sheet.data.list = list; renderSheet(); } },
  async sessDrop(d) {
    if (!confirm('Scollegare questo dispositivo? Dovrà rientrare con il PIN.')) return;
    await api('DELETE', '/api/sessions/' + d.id);
    toast('SCOLLEGATO', 'Se non lo riconosci, cambia anche il PIN');
    A.sessOpen();
  },
  async savePin() {
    const d = ui.sheet.data;
    if (!/^\d{6,12}$/.test(d.p1 || '')) return toast('PIN NON VALIDO', 'Da 6 a 12 cifre', 'err');
    if (d.p1 !== d.p2) return toast('I PIN NON COINCIDONO', '', 'err');
    await api('POST', '/api/pin', { oldPin: d.old, newPin: d.p1 });
    S.pinWeak = false; closeSheet(); toast('PIN CAMBIATO', 'Gli altri dispositivi sono stati disconnessi');
  },
  async logoutOthers() {
    if (!confirm('Disconnettere tutti gli altri telefoni e browser (anche quelli di ' + partner().name + ')?')) return;
    const r = await api('POST', '/api/logout-others');
    toast('FATTO', `${r.n} sessioni chiuse`);
  },
  toggleLog() { ui.logOpen = !ui.logOpen; renderPanel(true); },
  toggleQa() { ui.qaOpen = !ui.qaOpen; renderPanel(true); },
  toggleQaHow() { ui.qaHow = !ui.qaHow; renderPanel(true); },
  async copyQuick(d) {
    const url = quickUrl(JSON.parse(d.p));
    try { await navigator.clipboard.writeText(url); toast('LINK COPIATO', `${d.name}: incollalo in Comandi`); }
    catch { prompt('Copia questo link:', url); }
  },
  async testQuick() { const t = await fetch(quickUrl({ a: 'stato' })).then(r => r.text()); toast('STATO', t, '', 8000); },
  toggleHowto() { ui.howto = !ui.howto; renderPanel(true); },
  async copyArrive(d) {
    const url = arriveUrl(d.id);
    try { await navigator.clipboard.writeText(url); toast('LINK COPIATO', 'Ora incollalo nell’azione "Ottieni contenuto dell’URL"'); }
    catch { prompt('Copia questo link:', url); }
  },
  async testArrive(d) {
    const r = await fetch(arriveUrl(d.id)).then(r => r.text());
    toast('PROVA ARRIVO', r);
  },
  async rotateKey() {
    if (!confirm('I link già inseriti nei Comandi smetteranno di funzionare. Continuare?')) return;
    const r = await api('POST', '/api/shortcut/rotate'); S.shortcutKey = r.key; renderPanel(true);
  },
  async testPush() { await api('POST', '/api/push/test'); },
  toggleGeo() { pref.geo = !pref.geo; pref.geo ? startGeo() : stopGeo(); renderPanel(true); },
  toggleShare() {
    pref.share = !pref.share;
    if (pref.share) { if (!pref.geo) { pref.geo = true; startGeo(); } lastShared = null; shareLocation(); }
    else api('POST', '/api/location', { off: true });
    renderPanel(true);
  },
  async saveName() { const n = $('#myName').value.trim(); if (!n) return; await api('PATCH', '/api/users/' + S.me, { name: n }); toast('SALVATO', n); },
  async setColor(d) { await api('PATCH', '/api/users/' + S.me, { color: d.c }); },
  async saveFamily() {
    await api('PATCH', '/api/settings', { household: $('#household').value, babyName: $('#babyName').value });
    toast('SALVATO', '');
  },
  async delPlace(d) { if (!confirm('Eliminare il luogo?')) return; await api('DELETE', '/api/places/' + d.id); await refresh(); },
  async savePlaceSheet() {
    const d = ui.sheet.data;
    if (!d.place) return toast('MANCA LA POSIZIONE', 'Cerca o tocca la mappa', 'err');
    await api('POST', '/api/places', { ...d.place, name: d.name || d.place.label, type: d.type });
    toast('LUOGO SALVATO', d.name || d.place.label);
    closeSheet(); await refresh();
  },

  // sheet
  closeSheet() { closeSheet(); },
  sheetBg(d, el, ev) { if (ev.target === el) closeSheet(); },
  // mappa
  locate() {
    if (!pref.geo) { pref.geo = true; startGeo(); }
    if (ui.pos) map.flyTo({ center: [ui.pos.lng, ui.pos.lat], zoom: 16 });
    else toast('RICERCA GPS…', 'Consenti l’accesso alla posizione');
  },
  poiMission() {
    const p = ui.poi; if (!p) return;
    closePopup();
    const type = MISSION_FOR[p.cat];
    ui.draft = newDraft(); ui.editId = null; ui.pp = {};
    const t = TEMPLATES.find(t => t.type === type);
    if (t) Object.assign(ui.draft, { type: t.type, subtitle: t.subtitle, title: t.title, details: t.details || '', reward: t.reward, hearts: t.hearts, urgency: t.urgency || 'normale' });
    else ui.draft.type = type;
    ui.draft.objectives[0].text = t?.obj || '';
    ui.draft.objectives[0].place = { lat: p.lat, lng: p.lng, label: p.label };
    go('missioni', 'form');
  },
  poiSave() {
    const p = ui.poi; if (!p) return;
    closePopup();
    const type = { spesa: 'spesa', farmacia: 'farmacia', tabacchi: 'tabacchi', posta: 'posta', vestiti: 'vestiti', cibo: 'cibo', bimba: 'bimba' }[p.cat] || 'pin';
    openSheet('place', { name: p.name, type, place: { lat: p.lat, lng: p.lng, label: p.label } });
  },
  stripCard(d) { const m = S.missions.find(x => x.id === d.id); const p = m.objectives.find(o => o.place && !o.done)?.place || m.objectives.find(o => o.place)?.place; if (p) { map.flyTo({ center: [p.lng, p.lat], zoom: 16 }); setTimeout(() => openPopup(m.id), 500); } else openMission(m.id); },
  popDetail(d) { closePopup(); openMission(d.id); },
};
const CATS_LABELS = Object.values(CATS).map(c => c.label);
const AFTER = {
  preview: updatePreview,
  sheet: () => {},
  sheetAmount: () => { const i = $('#amountInput'); if (i) i.value = ui.sheet.data.amount; },
  saveRadius: () => { api('PATCH', '/api/settings', { radius: ui.settings.radius }); S.settings.radius = ui.settings.radius; delete ui.settings; },
  vsearch: () => { VS.q = ui.vs?.q || ''; const l = $('#vlist'); if (l) l.innerHTML = vlistHtml(); },
  vStrength: () => { const el = $('#vStr'), st = VX.strength(ui.sheet?.data?.p1); if (el) { el.className = 'vstr s' + st.score; el.querySelector('span').textContent = st.label; } },
  savePronoun: () => { api('PATCH', '/api/users/' + S.me, { pronoun: ui._pronoun }); me().pronoun = ui._pronoun; },
};
function medData(mt, time) {
  if (!mt) return { medId: '', name: '', dose: '', unit: 'ml', time };
  const last = S.meds.find(x => x.medId === mt.id);
  const next = last && mt.intervalH ? last.ts + mt.intervalH * 3600000 : null;
  return { medId: mt.id, name: mt.name, dose: mt.dose || last?.dose || '', unit: mt.unit || last?.unit || 'ml', time, warn: next && next > Date.now() ? `Ultima dose ${ago(last.ts)}: l'intervallo consigliato è di ${mt.intervalH} h (prossima dalle ${fmtTime(next)})` : '' };
}
function rerenderPickerHost() { if (ui.sheet) renderSheet(); else renderPanel(true); }

function openMission(id) {
  const m = S.missions.find(x => x.id === id);
  if (!m) return;
  if (m.assignee === S.me && !m.seen) { api('POST', `/api/missions/${id}/seen`).catch(() => {}); m.seen = true; }
  go('missioni', 'detail', { missionId: id });
}

// listener globali
document.addEventListener('click', e => {
  sfx.unlock();
  const el = e.target.closest('[data-act]');
  if (!el) return;
  // tocco dentro un pannello (non sullo sfondo): lascia lavorare label, selettori file, link
  if (el.dataset.act === 'sheetBg' && e.target !== el) return;
  const fn = A[el.dataset.act];
  if (fn) { e.preventDefault(); Promise.resolve(fn(el.dataset, el, e)).catch(err => console.error(err)); }
});
document.addEventListener('input', e => {
  const el = e.target, path = el.dataset?.bind;
  if (!path) return;
  let v = el.value;
  if (el.dataset.num) v = v === '' ? '' : Number(v);
  setPath(ui, path, v);
  if (el.dataset.after && AFTER[el.dataset.after]) AFTER[el.dataset.after]();
});
document.addEventListener('change', e => { if (e.target.tagName === 'SELECT' && e.target.dataset.bind) e.target.dispatchEvent(new Event('input', { bubbles: true })); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'pinInput') A.doLogin(); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'vPass') A.vUnlock(); });
// archivio: file scelti / foto scattate
document.addEventListener('change', e => {
  const t = e.target, f = t.files?.[0];
  if (['vFiles', 'vDir', 'vZip'].includes(t.id)) { const files = [...t.files]; closeSheet(); pickedFiles(files).catch(err => toast('ERRORE', err.message, 'err')); }
  if (t.id === 'vScanFirst' || t.id === 'vScanMore') scanAdd(f).catch(err => toast('ERRORE', err.message, 'err'));
});
// archivio: trascina file e cartelle (computer)
async function entriesToFiles(entry, path = '') {
  if (entry.isFile) return [await new Promise((res, rej) => entry.file(f => { f._path = path + f.name; res(f); }, rej))];
  const reader = entry.createReader(), out = [];
  for (;;) { const batch = await new Promise((res, rej) => reader.readEntries(res, rej)); if (!batch.length) break; for (const e of batch) out.push(...await entriesToFiles(e, path + entry.name + '/')); }
  return out;
}
document.addEventListener('dragover', e => { if (ui.tab === 'archivio' && VX.isOpen()) { e.preventDefault(); document.body.classList.add('vdrop'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('vdrop'); });
document.addEventListener('drop', async e => {
  document.body.classList.remove('vdrop');
  if (ui.tab !== 'archivio' || !VX.isOpen()) return;
  e.preventDefault();
  const items = [...(e.dataTransfer.items || [])].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  const files = items.length ? (await Promise.all(items.map(en => entriesToFiles(en)))).flat() : [...e.dataTransfer.files];
  pickedFiles(files).catch(err => toast('ERRORE', err.message, 'err'));
});
// archivio: si richiude da solo dopo 5 minuti senza attività o 1 minuto fuori dall'app
['pointerdown', 'keydown', 'scroll'].forEach(ev => document.addEventListener(ev, () => { VS.lastAct = Date.now(); }, { capture: true, passive: true }));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) VS.hiddenAt = Date.now();
  else if (VX.isOpen() && VS.hiddenAt && Date.now() - VS.hiddenAt > 60000) lockVault('Richiuso mentre eri fuori dall’app');
});
setInterval(() => { if (VX.isOpen() && Date.now() - VS.lastAct > VAULT_IDLE) lockVault('Richiuso per inattività'); }, 15000);

// =====================================================================  MAPPA
let map = null;
const markers = new Map();      // key -> {marker, hash}
let popup = null;
function mapCenter() { if (!map) return null; const c = map.getCenter(); return { lat: c.lat, lng: c.lng }; }

async function initMap() {
  await loadPoiImages();
  const h = S.settings.home;
  map = new maplibregl.Map({
    container: 'map', style: buildStyle(),
    center: h ? [h.lng, h.lat] : [12.4964, 41.9028], zoom: h ? 15 : 12.5,
    attributionControl: { compact: true }, pitchWithRotate: false, dragRotate: false,
  });
  map.touchZoomRotate.disableRotation();
  window.__map = map;
  syncMarkers();
  map.on('styleimagemissing', e => addPoiImage(e.id));
  const POI_LAYERS = ['myplaces', 'poi-main', 'poi-other'];
  const poiAt = pt => map.queryRenderedFeatures([[pt.x - 14, pt.y - 14], [pt.x + 14, pt.y + 14]], { layers: POI_LAYERS }).filter(f => !f.state?.hidden)[0];
  map.on('data', e => { if (e.sourceId === 'omt' && e.dataType === 'source') poiDirty = true; });
  map.on('idle', () => { if (poiDirty) { poiDirty = false; hideCoveredPois(); } });
  map.on('load', () => syncMarkers());
  map.on('click', e => {
    const f = poiAt(e.point);
    if (ui.mapPick) {
      if (f) pickPoi(f); else map.easeTo({ center: e.lngLat });
      return;
    }
    if (f) openPoiPopup(f);
  });
  map.on('mousemove', e => { map.getCanvas().style.cursor = poiAt(e.point) ? 'pointer' : ''; });
  map.on('error', e => console.warn('map', e?.error?.message));
}

function mkMission(m, o, cls) {
  const d = o.place ? haversine(refPos(), o.place) : null;
  const el = document.createElement('div');
  el.className = 'mk ' + cls;
  el.innerHTML = `<svg class="ring" viewBox="0 0 50 50"><circle cx="25" cy="25" r="21" stroke-dasharray="44 22"/></svg>
    <div class="drop"></div><div class="ic">${icon(m.type)}</div>${m.hearts ? `<div class="hb">${ICONS.heartFill}</div>` : ''}
    ${d != null && cls !== 'draft' ? `<div class="dist">${fmtDist(d)}</div>` : ''}`;
  return el;
}
function mkBlip(ic, cls, label) {
  const el = document.createElement('div');
  el.innerHTML = `<div class="blip ${cls}">${icon(ic)}</div>${label ? `<div class="blip-label">${esc(label)}</div>` : ''}`;
  return el;
}
function setMarker(key, lngLat, hash, build, onClick, anchor = 'bottom') {
  const cur = markers.get(key);
  if (cur && cur.hash === hash) { cur.marker.setLngLat(lngLat); cur.keep = true; return; }
  cur?.marker.remove();
  const el = build();
  if (onClick) el.addEventListener('click', ev => { ev.stopPropagation(); onClick(); });
  const marker = new maplibregl.Marker({ element: el, anchor, offset: anchor === 'bottom' ? [0, 17] : [0, 0] }).setLngLat(lngLat).addTo(map);
  markers.set(key, { marker, hash, keep: true });
}
function syncMarkers() {
  if (!map || !S) return;
  for (const v of markers.values()) v.keep = false;
  const rp = refPos(); const rpk = rp ? `${rp.lat.toFixed(4)},${rp.lng.toFixed(4)}` : '';
  // casa e luoghi salvati (simboli della mappa); sotto una missione attiva si mostra solo la missione
  const spots = missionSpots();
  const covered = p => spots.some(q => haversine(p, q) < 40);
  syncMyPlaces(covered);
  hideCoveredPois();
  // missioni attive
  for (const m of S.missions) {
    if (m.status !== 'attiva') continue;
    const mine = m.assignee === S.me;
    for (const o of m.objectives) {
      if (!o.place || o.done) continue;
      setMarker(`m:${m.id}:${o.id}`, [o.place.lng, o.place.lat], [m.type, m.hearts, mine, rpk, ui.selMarker === m.id].join('|'),
        () => { const el = mkMission(m, o, mine ? (ui.selMarker === m.id ? 'sel' : '') : 'other'); return el; }, () => openPopup(m.id, o.id));
    }
  }
  // bozza
  if (ui.draft && ui.tab === 'missioni' && ui.view === 'form') {
    for (const o of ui.draft.objectives) if (o.place) setMarker('d:' + o.id, [o.place.lng, o.place.lat], 'd' + ui.draft.type + o.place.lat + o.place.lng + ui.draft.hearts, () => mkMission(ui.draft, o, 'draft'));
  }
  // giocatori
  const p = partner(), pl = S.locations[p.id];
  if (pl && Date.now() - pl.ts < 6 * 3600000) setMarker('u:' + p.id, [pl.lng, pl.lat], p.initial + p.color, () => {
    const el = document.createElement('div'); el.className = 'player'; el.style.background = p.color; el.textContent = p.initial; el.title = `${p.name} · ${ago(pl.ts)}`; return el;
  }, () => toast(p.name.toUpperCase(), `Posizione aggiornata ${ago(pl.ts)}`), 'center');
  if (ui.pos) setMarker('me', [ui.pos.lng, ui.pos.lat], 'me', () => { const el = document.createElement('div'); el.className = 'player me'; return el; }, null, 'center');
  for (const [k, v] of markers) if (!v.keep) { v.marker.remove(); markers.delete(k); }
}

// ---------- punti di interesse della mappa (negozi, farmacie…) ----------
// le icone vengono preparate prima di creare la mappa e aggiunte in modo sincrono
const poiImgs = {};
function loadPoiImages() {
  const make = (name, iconName, small) => new Promise(res => {
    const inner = icon(iconName).replace('<svg ', '<svg x="11" y="11" width="18" height="18" ').replace(/currentColor/g, '#ffffff').replace('stroke-width="2"', 'stroke-width="2.3"');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="21" r="${small ? 13 : 17}" fill="rgba(0,0,0,.25)"/><circle cx="20" cy="20" r="${small ? 13 : 17}" fill="#1b1c3b" stroke="#ffffff" stroke-width="2"/>${small ? '<circle cx="20" cy="20" r="4" fill="#ffffff"/>' : inner}</svg>`;
    const img = new Image(40, 40);
    img.onload = () => { poiImgs[name] = img; res(); };
    img.onerror = res;
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
  return Promise.all([...Object.keys(POI_CATS).map(k => make('poi-' + k, k)), make('poi-casa', 'casa'), make('poi-mio', 'star'), make('poi-pin', 'pin', true)]);
}
function addPoiImage(id) { if (poiImgs[id] && !map.hasImage(id)) map.addImage(id, poiImgs[id], { pixelRatio: 2 }); }
const POI_LABEL = { spesa: 'Alimentari', farmacia: 'Salute', tabacchi: 'Tabacchi', posta: 'Posta', vestiti: 'Lavanderia', cibo: 'Cibo', bimba: 'Bimbi', pin: 'Luogo' };
const POI_SUB = { supermarket: 'Supermercato', convenience: 'Minimarket', greengrocer: 'Fruttivendolo', butcher: 'Macelleria', bakery: 'Panificio', pastry: 'Pasticceria',
  pharmacy: 'Farmacia', chemist: 'Drogheria', doctors: 'Medico', clinic: 'Clinica', hospital: 'Ospedale', dentist: 'Dentista', tobacco: 'Tabaccheria', newsagent: 'Edicola',
  post_office: 'Ufficio postale', parcel_locker: 'Locker pacchi', laundry: 'Lavanderia', dry_cleaning: 'Tintoria', restaurant: 'Ristorante', fast_food: 'Fast food', cafe: 'Caffè',
  bar: 'Bar', ice_cream: 'Gelateria', kindergarten: 'Asilo', childcare: 'Nido', baby_goods: 'Articoli per bambini', toys: 'Giocattoli' };
const MISSION_FOR = { spesa: 'spesa', farmacia: 'farmacia', tabacchi: 'pacco', posta: 'posta', vestiti: 'vestiti', cibo: 'cibo', bimba: 'bimba', casa: 'casa', pin: 'cuore' };
const PLACE_ICON = { casa: 'poi-casa', spesa: 'poi-spesa', farmacia: 'poi-farmacia', tabacchi: 'poi-tabacchi', posta: 'poi-posta', vestiti: 'poi-vestiti', cibo: 'poi-cibo', bimba: 'poi-bimba', pin: 'poi-mio' };
// luoghi salvati e casa come simboli della mappa (stesso stile dei negozi)
function syncMyPlaces(covered) {
  const src = map?.getSource('myplaces');
  if (!src) return;
  const feats = [];
  const h = S.settings.home;
  if (h && !covered(h)) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [h.lng, h.lat] }, properties: { pid: 'home', name: 'Casa', type: 'casa', icon: 'poi-casa' } });
  for (const p of S.places) if (!covered(p)) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { pid: p.id, name: p.name, type: p.type, icon: PLACE_ICON[p.type] || 'poi-mio' } });
  src.setData({ type: 'FeatureCollection', features: feats });
}
// i punti della mappa sotto una missione attiva vengono nascosti: resta solo la missione
let poiDirty = false, hiddenPois = new Set();
function missionSpots() { return S.missions.filter(m => m.status === 'attiva').flatMap(m => m.objectives.filter(o => o.place && !o.done).map(o => o.place)); }
function hideCoveredPois() {
  if (!map?.getSource('omt')) return;
  const spots = missionSpots();
  const next = new Set();
  if (spots.length) {
    for (const f of map.querySourceFeatures('omt', { sourceLayer: 'poi' })) {
      if (f.id == null || f.geometry.type !== 'Point') continue;
      const [lng, lat] = f.geometry.coordinates;
      if (spots.some(q => haversine({ lat, lng }, q) < 35)) next.add(f.id);
    }
  }
  for (const id of hiddenPois) if (!next.has(id)) map.setFeatureState({ source: 'omt', sourceLayer: 'poi', id }, { hidden: false });
  for (const id of next) map.setFeatureState({ source: 'omt', sourceLayer: 'poi', id }, { hidden: true });
  hiddenPois = next;
}
const PLACE_LABEL = Object.fromEntries(PLACE_TYPES);
function poiInfo(f) {
  if (f.layer.id === 'myplaces') {
    const [lng, lat] = f.geometry.coordinates, t = f.properties.type;
    return { lat, lng, name: f.properties.name, cat: t, kind: f.properties.pid === 'home' ? 'Casa' : PLACE_LABEL[t] || 'Luogo salvato', saved: true };
  }
  const sub = f.properties.subclass;
  const cat = Object.keys(POI_CATS).find(k => POI_CATS[k].includes(sub)) || 'pin';
  const [lng, lat] = f.geometry.coordinates;
  return { lat, lng, name: f.properties['name:it'] || f.properties.name, cat, kind: POI_SUB[sub] || POI_LABEL[cat] };
}
async function poiLabel(p) {
  const street = await reverse(p);
  if (!street || /^\d/.test(street)) return p.name;
  if (street.startsWith(p.name)) return street.split(', ').slice(0, 2).join(', ');
  return `${p.name}, ${street.split(',')[0]}`;
}
async function pickPoi(f) {
  const p = poiInfo(f);
  const key = ui.mapPick;
  endMapPick();
  setPickPlace(key, { lat: p.lat, lng: p.lng, label: p.name });
  const label = await poiLabel(p);
  if (getPickPlace(key)?.lat === p.lat) setPickPlace(key, { lat: p.lat, lng: p.lng, label });
}
let poiPopup = null;
async function openPoiPopup(f) {
  const p = poiInfo(f);
  closePopup(); poiPopup?.remove();
  ui.poi = { ...p, label: p.name };
  const saved = p.saved || S.places.some(x => haversine(x, p) < 25);
  const html = `<div class="popcard"><div class="mcard">
      <div class="sub">${esc(p.kind)}</div>
      <div class="hd"><span class="av" style="background:#15162d;color:var(--pink);border:1px solid var(--pink)">${icon(p.cat)}</span><h3>${esc(p.name)}</h3></div>
      <div class="ft">${ICONS.pin}<span class="grow" id="poiAddr">…</span>${refPos() ? `<b>${fmtDist(haversine(refPos(), p))}</b>` : ''}</div>
    </div>
    <div class="btns" style="margin-top:6px">
      <button class="btn primary sm" data-act="poiMission">${ICONS.plus} Missione qui</button>
      ${saved ? '' : `<button class="btn ghost sm" style="background:#15162d" data-act="poiSave">${ICONS.star}</button>`}
      <button class="btn ghost sm" style="background:#15162d" data-act="nav" data-lat="${p.lat}" data-lng="${p.lng}">${ICONS.nav}</button>
    </div></div>`;
  poiPopup = new maplibregl.Popup({ closeButton: false, offset: [0, -16], maxWidth: '320px', anchor: 'bottom' }).setLngLat([p.lng, p.lat]).setHTML(html).addTo(map);
  map.easeTo({ center: [p.lng, p.lat], offset: [0, 110], duration: 400 });
  const label = await poiLabel(p);
  if (ui.poi?.lat === p.lat) {
    ui.poi.label = label;
    const el = document.getElementById('poiAddr');
    if (el) el.textContent = label.slice(p.name.length + 2) || p.kind;
  }
}

function openPopup(mid, oid) {
  const m = S.missions.find(x => x.id === mid);
  if (!m) return;
  const o = m.objectives.find(x => x.id === oid) || m.objectives.find(x => x.place && !x.done) || m.objectives.find(x => x.place);
  if (!o?.place) return;
  closePopup();
  if (m.assignee === S.me && !m.seen) { api('POST', `/api/missions/${m.id}/seen`).catch(() => {}); }
  const mine = m.assignee === S.me;
  const html = `<div class="popcard">${missionCard(m, {})}
    <div class="btns" style="margin-top:6px">
      <button class="btn primary sm" data-act="popDetail" data-id="${m.id}">Dettagli</button>
      <button class="btn ghost sm" style="background:#15162d" data-act="nav" data-lat="${o.place.lat}" data-lng="${o.place.lng}">${ICONS.nav} Naviga</button>
      ${mine ? `<button class="btn green sm" data-act="complete" data-id="${m.id}">${ICONS.check}</button>` : ''}
    </div></div>`;
  popup = new maplibregl.Popup({ closeButton: false, offset: [0, -58], maxWidth: '320px', anchor: 'bottom' }).setLngLat([o.place.lng, o.place.lat]).setHTML(html).addTo(map);
  map.easeTo({ center: [o.place.lng, o.place.lat], offset: [0, 150], duration: 400 });
  ui.selMarker = m.id; syncMarkers();
  popup.on('close', () => { if (ui.selMarker === m.id) { ui.selMarker = null; syncMarkers(); } });
}
function closePopup() { popup?.remove(); popup = null; poiPopup?.remove(); poiPopup = null; }

function renderMapUI() {
  const host = $('#mapui');
  if (ui.mapPick) {
    host.innerHTML = `<div class="pickbar">Tocca un negozio o sposta la mappa <button class="btn sm primary" data-act="pickConfirm">Conferma</button><button class="btn sm ghost" data-act="pickCancel">${ICONS.close}</button></div>
      <svg class="crosshair" viewBox="0 0 44 44"><circle cx="22" cy="22" r="9" fill="none" stroke="currentColor" stroke-width="3"/><path d="M22 2v10M22 32v10M2 22h10M32 22h10" stroke="#15162d" stroke-width="3"/></svg>`;
    return;
  }
  if (ui.tab !== 'mappa') { host.innerHTML = ''; return; }
  host.innerHTML = `
    <button class="fab" style="bottom:calc(var(--safe-b) + 24px)" data-act="newMission">${ICONS.plus}</button>
    <button class="fab sec" style="bottom:calc(var(--safe-b) + 86px);right:18px" data-act="locate">${ICONS.locate}</button>`;
}

function startMapPick(key) {
  ui.mapPick = key;
  document.body.classList.add('picking');
  $('#panel').classList.add('hide');
  $('#sheet').style.display = 'none';
  $('#map').classList.remove('blurred');
  const cur = getPickPlace(key) || refPos();
  if (cur) map.jumpTo({ center: [cur.lng, cur.lat], zoom: 16 });
  renderMapUI();
}
function endMapPick() {
  ui.mapPick = null;
  document.body.classList.remove('picking');
  $('#sheet').style.display = '';
  renderPanel(true);
  renderMapUI();
}

// =====================================================================  GEOLOCALIZZAZIONE + PROSSIMITÀ
let watchId = null, lastShared = null;
function startGeo() {
  if (!('geolocation' in navigator)) return toast('GPS NON DISPONIBILE', '', 'err');
  if (watchId != null) return;
  let first = !ui.pos;
  watchId = navigator.geolocation.watchPosition(p => {
    ui.pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
    if (first && !S.settings.home && map) { map.jumpTo({ center: [ui.pos.lng, ui.pos.lat], zoom: 15 }); }
    first = false;
    syncMarkers();
    checkProximity();
    shareLocation();
  }, err => { if (err.code === 1) { toast('POSIZIONE NEGATA', 'Abilita la posizione per Safari/Chrome nelle impostazioni del telefono', 'err'); pref.geo = false; stopGeo(); } },
  { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
}
function stopGeo() { if (watchId != null) navigator.geolocation.clearWatch(watchId); watchId = null; }

function shareLocation() {
  if (!pref.share || !ui.pos) return;
  const t = Date.now();
  if (lastShared && t - lastShared.t < 60000 && haversine(lastShared, ui.pos) < 80) return;
  lastShared = { ...ui.pos, t };
  api('POST', '/api/location', { lat: ui.pos.lat, lng: ui.pos.lng }).catch(() => {});
}

const nearState = JSON.parse(localStorage.getItem('near') || '{}');
function checkProximity() {
  if (!ui.pos || !S) return;
  const R = S.settings.radius || 150;
  let changed = false;
  for (const m of S.missions) {
    if (m.status !== 'attiva' || m.assignee !== S.me) continue;
    for (const o of m.objectives) {
      if (!o.place || o.done) continue;
      const key = m.id + ':' + o.id;
      const d = haversine(ui.pos, o.place);
      if (d <= R && !nearState[key]) {
        nearState[key] = Date.now(); changed = true;
        nearAlert(m, o, d);
      } else if (d > R * 2.5 && nearState[key]) { delete nearState[key]; changed = true; }
    }
  }
  if (changed) localStorage.setItem('near', JSON.stringify(nearState));
}
async function nearAlert(m, o, d) {
  const title = `SEI VICINO · ${m.title.toUpperCase()}`;
  const body = `${o.text || m.title} — ${o.place.label} (${fmtDist(d)})`;
  sfx.near();
  if (navigator.vibrate) navigator.vibrate([120, 60, 120, 60, 240]);
  toast(title, body, '', 8000);
  try {
    if (window.Notification?.permission === 'granted') {
      const reg = await navigator.serviceWorker.ready;
      reg.showNotification(title, { body, tag: 'near-' + m.id, icon: '/icons/icon-192.png', badge: '/icons/badge.png', data: { url: '/?mission=' + m.id }, vibrate: [120, 60, 120] });
    }
  } catch {}
}

// =====================================================================  PUSH
async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    toast('NOTIFICHE NON SUPPORTATE', isIOS() ? 'Su iPhone aggiungi prima l’app alla schermata Home e aprila da lì.' : 'Questo browser non supporta le notifiche push.', 'err', 7000);
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return toast('PERMESSO NEGATO', 'Abilita le notifiche dalle impostazioni', 'err');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(S.pushKey) });
  await api('POST', '/api/push/subscribe', sub.toJSON());
  S.hasPush = true;
  toast('NOTIFICHE ATTIVE', 'Riceverai missioni e promemoria');
}

// ricalcola tempi relativi ogni minuto
setInterval(() => { if (S && !ui.sheet && ui.view !== 'form' && !document.activeElement?.matches('input,textarea,select')) { renderPanel(true); renderMapUI(); } }, 60000);
window.addEventListener('resize', () => { if (S) $('#map').classList.toggle('blurred', ui.tab !== 'mappa' && innerWidth < 900); });

boot();
