import { ICONS, MISSION_TYPES, PLACE_TYPES, icon } from './icons.js';
import { buildStyle, POI_CATS } from './mapstyle.js';
import { CATS, searchAddress, nearby, reverse } from './geo.js';
import {
  $, esc, money, haversine, fmtDist, fmtTime, fmtDay, fmtWhen, dayKey, startOfDay, MESI, ago, until, dur,
  toLocalInput, fromLocalInput, getPath, setPath, rid, isIOS, navUrl, NAV_APPS, urlB64ToUint8Array,
} from './util.js';
import { sfx } from './sfx.js';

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
      <input class="input pin" data-bind="setup.pin" inputmode="numeric" type="password" maxlength="8" placeholder="••••">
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
    <input class="input pin" data-bind="login.pin" inputmode="numeric" type="password" maxlength="8" placeholder="••••" id="pinInput">
    ${msg ? `<div class="note" style="color:var(--red)">${esc(msg)}</div>` : ''}
    <div style="height:16px"></div>
    <button class="btn primary" data-act="doLogin">Entra</button>
  </div></div>`;
}

function logout(silent) {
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

function connectStream() {
  es?.close();
  es = new EventSource('/api/stream?token=' + token);
  es.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'sync' && msg.version !== S.version) refresh().catch(() => {});
    if (msg.type === 'notify') onNotify(msg);
  };
  es.onerror = () => { es.close(); setTimeout(connectStream, 4000); };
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
  renderTopbar();
  const editing = ui.view === 'form' || ui.sheet || document.activeElement?.matches('input,textarea,select');
  if (!editing) renderPanel(true);
  renderMapUI();
  syncMarkers();
  checkProximity();
}

const TABS = () => [
  ['mappa', 'Mappa'], ['missioni', 'Missioni'], ['calendario', 'Agenda'],
  ['bimba', S.settings.babyName || 'Bimba'], ['banca', 'Banca'], ['profilo', 'Profilo'],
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
    calendario: viewCalendar, bimba: viewBaby, banca: viewBank, profilo: viewProfile,
  }[ui.tab];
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
      <div class="tile sleep ${sleeping ? 'on' : ''}"><div class="k">${sleeping ? 'Sta dormendo' : 'Sveglia da'}</div>
        <div class="v">${sl ? dur(now - (sleeping ? sl.ts : sl.end)) : '—'}</div>
        <div class="s">${!sl ? 'Nessun pisolino' : sleeping ? `Dalle ${fmtTime(sl.ts)}` : `Ultimo: ${dur(sl.end - sl.ts)}`}${sleptToday ? ` · oggi ${dur(sleptToday)}` : ''}</div></div>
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
    <button class="fold ${ui.qaOpen ? 'open' : ''}" data-act="toggleQa" style="margin-top:8px">
      <span class="fold-ic">${ICONS.bell}</span>
      <span class="fold-t"><b>Pulsanti rapidi iPhone</b><small>Widget, schermata di blocco, Siri</small></span>
      <span class="fold-ch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
    </button>
    ${ui.qaOpen ? `<div class="fold-body">${quickSection()}</div>` : ''}`;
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
  if (f.kind === 'seno') return `seno${f.side ? ' ' + f.side : ''}${f.minutes ? ` · ${f.minutes} min` : ''}`;
  if (f.kind === 'pappa') return `pappa${f.food ? ': ' + esc(f.food) : ''}${f.amount ? ` · ${f.amount} ${f.unit}` : ''}`;
  return `${f.kind}${f.amount ? ` · ${f.amount} ${f.unit}` : ''}`;
}
function logSummary() {
  const t0 = startOfDay(Date.now());
  const n = [S.feeds, S.meds, S.diapers, S.sleeps || []].reduce((a, c) => a + c.filter(x => x.ts >= t0).length, 0);
  return n ? `${n} ${n === 1 ? 'voce' : 'voci'} oggi · pasti, medicine, pannolini, nanna` : 'Nessuna voce oggi';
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
  ].filter(x => x.ts > Date.now() - (ui.logAll ? 30 : 3) * 86400000).sort((a, b) => b.ts - a.ts);
  if (!items.length) return '<div class="muted">Ancora niente. Usa i pulsanti qui sopra.</div>';
  let out = '', lastDay = '';
  for (const it of items) {
    const dk = dayKey(it.ts);
    if (dk !== lastDay) { out += `<div class="dayhead">${fmtDay(it.ts)}</div>`; lastDay = dk; }
    out += `<div class="li" ${it.edit ? `data-act="editSleep" data-id="${it.id}"` : ''}><span class="ic">${ICONS[it.ic]}</span><div class="t"><b>${it.t}</b><small>${it.range || fmtTime(it.ts)} · ${esc(user(it.by).name)}${it.extra ? ' · ' + it.extra : ''}${it.notes ? ' · ' + esc(it.notes) : ''}</small></div>
      <button class="del" data-act="delBaby" data-col="${it.col}" data-id="${it.id}">${ICONS.trash}</button></div>`;
  }
  return `<div class="list">${out}</div>${ui.logAll ? '' : '<div style="height:8px"></div><button class="btn ghost sm" style="width:100%" data-act="logAll">Mostra ultimi 30 giorni</button>'}`;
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
    <div class="label">Nuovo PIN <small>lascia vuoto per non cambiarlo</small></div><input class="input pin" id="newPin" type="password" inputmode="numeric" maxlength="8" placeholder="••••">
    <div style="height:8px"></div><button class="btn ghost sm" style="width:100%" data-act="saveFamily">Salva</button>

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
        <button class="btn ghost sm" style="width:100%;margin-top:10px" data-act="sleepManual">Inserisci orari a mano (pisolino già finito)</button>` : `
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
  tab(d) { go(d.tab); if (d.tab === 'mappa') closePopup(); },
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
  async sleepStart() {
    const prev = (S.sleeps || []).find(x => x.end);
    await api('POST', '/api/baby/sleeps', { ts: Date.now() });
    toast('BUONA NANNA', `Pisolino iniziato alle ${fmtTime(Date.now())}${prev ? ` · era sveglia da ${dur(Date.now() - prev.end)}` : ''}`);
    if (ui.sheet) closeSheet(); await refresh(); renderPanel(true);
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
    await api('PATCH', '/api/settings', { household: $('#household').value, babyName: $('#babyName').value, newPin: $('#newPin').value || undefined });
    toast('SALVATO', $('#newPin').value ? 'PIN aggiornato' : '');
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
  // appuntamenti nei prossimi 7 giorni
  for (const e of S.events) if (e.place && e.start > Date.now() - 3600000 && e.start < Date.now() + 7 * 86400000)
    setMarker('e:' + e.id, [e.place.lng, e.place.lat], e.title + e.start, () => mkBlip('cal', 'event', `${e.title} · ${fmtDay(e.start)} ${fmtTime(e.start)}`), () => { go('calendario'); A.editEvent({ id: e.id }, null, { target: document.body }); }, 'center');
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
