// Archivio documenti cifrato end-to-end.
// Il server NON vede mai i documenti né la frase segreta: riceve solo byte cifrati dal telefono
// (AES-GCM 256) e una "chiave di accesso" derivata dalla frase, di cui conserva solo l'hash scrypt.
// La chiave che decifra i documenti si ricava solo dalla frase (o dal codice di recupero, o da Face ID)
// e resta nella memoria del telefono finché l'archivio è aperto.
const crypto = require('crypto');
const express = require('express');

const B64 = /^[A-Za-z0-9+/=_-]+$/;
const HEX32 = /^[a-f0-9]{32}$/;
const MAX_FILE = 40 * 1024 * 1024;
const CAP = (Number(process.env.VAULT_MAX_MB) || 400) * 1024 * 1024;
const IDLE = 10 * 60 * 1000;      // la sessione dell'archivio scade dopo 10 min senza attività
const ABS = 2 * 60 * 60 * 1000;   // e comunque dopo 2 ore
const TRASH_DAYS = 30;            // i documenti eliminati restano nel cestino 30 giorni
const RESET_DELAY = 72 * 3600000; // azzeramento senza frase: parte dopo 72 ore (annullabile)

const b64 = (s, max = 4096) => typeof s === 'string' && s.length > 0 && s.length <= max && B64.test(s);
const scrypt = (key, salt) => crypto.scryptSync(Buffer.from(key, 'base64'), salt, 32, { N: 16384, r: 8, p: 1 });
function authRecord(authKey) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: scrypt(authKey, salt).toString('hex') };
}
function authOk(rec, authKey) {
  if (!rec || !b64(authKey, 200)) return false;
  return crypto.timingSafeEqual(scrypt(authKey, rec.salt), Buffer.from(rec.hash, 'hex'));
}
const kdfOk = k => k && b64(k.salt, 100) && Number.isInteger(k.iter) && k.iter >= 100000 && k.iter <= 5000000;

module.exports = function mountVault(app, ctx) {
  const { auth, persist: persistDb, push, other, store, limited, fail, succeed, waitMsg, checkPin, broadcast, ipOf } = ctx;
  // ogni modifica all'archivio avvisa l'altro telefono (solo "è cambiato qualcosa", niente contenuti)
  const persist = by => { persistDb(); if (by) { broadcast({ type: 'vault', by }); } };
  const ixOk = x => x === undefined || x === '-' || b64(x, 600000);
  const MAXB = 3000;
  const db = () => ctx.db();
  const now = () => Date.now();
  const V = () => {
    const d = db();
    if (!d.vault) d.vault = { setup: false, docs: [], devices: [], log: [] };
    if (!d.vault.folders) d.vault.folders = [];
    if (!d.vault.trash) d.vault.trash = [];     // documenti nel cestino {...doc, del, delBy}
    if (!d.vault.ftrash) d.vault.ftrash = [];   // cartelle nel cestino
    return d.vault;
  };
  const sessions = new Map(); // hash(vtoken) -> {u, exp, abs}
  const pending = new Map();  // blob caricato ma non ancora collegato: id -> {size, ts, u}
  const th = t => crypto.createHash('sha256').update(String(t)).digest('hex');

  function log(u, a, d) {
    const v = V();
    v.log.unshift({ ts: now(), u, a, d: d || '' });
    v.log = v.log.slice(0, 300);
  }
  function openSession(u) {
    const t = crypto.randomBytes(32).toString('hex');
    sessions.set(th(t), { u, exp: now() + IDLE, abs: now() + ABS });
    return t;
  }
  function vauth(req, res, next) {
    const s = sessions.get(th(req.headers['x-vault'] || ''));
    if (!s || s.u !== req.userId || s.exp < now() || s.abs < now()) return res.status(423).json({ error: 'Archivio bloccato', locked: true });
    s.exp = now() + IDLE;
    next();
  }
  setInterval(() => { for (const [k, s] of sessions) if (s.exp < now() || s.abs < now()) sessions.delete(k); }, 60000).unref();
  const used = () => V().docs.reduce((a, d) => a + (d.size || 0), 0) + V().trash.reduce((a, d) => a + (d.size || 0), 0) + [...pending.values()].reduce((a, p) => a + p.size, 0);
  // eliminare = spostare nel cestino (recuperabile per 30 giorni)
  function toTrash(docIds, folderIds, u) {
    const v = V(), ds = new Set(docIds), fs = new Set(folderIds);
    const movedD = v.docs.filter(d => ds.has(d.id)), movedF = v.folders.filter(f => fs.has(f.id));
    v.docs = v.docs.filter(d => !ds.has(d.id)); v.folders = v.folders.filter(f => !fs.has(f.id));
    v.trash.unshift(...movedD.map(d => ({ ...d, del: now(), delBy: u })));
    v.ftrash.unshift(...movedF.map(f => ({ ...f, del: now(), delBy: u })));
    if (movedD.length >= 10) push(other(u).id, { kind: 'security', tag: 'sec-vault-del', title: 'ARCHIVIO', body: `${db().users.find(x => x.id === u)?.name} ha spostato ${movedD.length} documenti nel cestino. Restano recuperabili per ${TRASH_DAYS} giorni.` });
    return { docs: movedD.length, folders: movedF.length };
  }
  async function purgeDocs(list) { for (const d of list) await store.delBlob(d.fileId).catch(() => {}); }
  const notifyBoth = body => { for (const u of db().users) push(u.id, { kind: 'security', tag: 'sec-vault', title: 'ARCHIVIO · SICUREZZA', body }); };

  // ------------------------------------------------ stato pubblico (niente di segreto)
  app.get('/api/vault/info', auth, (req, res) => {
    const v = V();
    res.json({
      setup: !!v.setup,
      kdf: v.setup ? v.kdf : null,
      rec: v.setup && v.rec ? { salt: v.rec.salt, iter: v.rec.iter } : null,
      devices: (v.devices || []).filter(d => d.userId === req.userId).map(d => ({ id: d.id, name: d.name, credId: d.credId, prfSalt: d.prfSalt, created: d.created })),
      wait: limited('vault:' + req.userId) || limited('vaultip:' + ipOf(req)),
      resetAt: v.resetAt || null, resetBy: v.resetBy || null,
    });
  });

  // ------------------------------------------------ creazione
  app.post('/api/vault/setup', auth, (req, res) => {
    const v = V(), b = req.body || {};
    if (v.setup) return res.status(400).json({ error: 'Archivio già creato' });
    if (!kdfOk(b.kdf) || !b64(b.wrapped, 300) || !b64(b.authKey, 200) || !b.rec || !kdfOk(b.rec) || !b64(b.rec.wrapped, 300) || !b64(b.rec.authKey, 200))
      return res.status(400).json({ error: 'Dati non validi' });
    Object.assign(v, {
      setup: true, created: now(), by: req.userId,
      kdf: { salt: b.kdf.salt, iter: b.kdf.iter }, wrapped: b.wrapped, auth: authRecord(b.authKey),
      rec: { salt: b.rec.salt, iter: b.rec.iter, wrapped: b.rec.wrapped, auth: authRecord(b.rec.authKey) },
      docs: [], folders: [], devices: [], log: [],
    });
    log(req.userId, 'setup');
    persist();
    push(other(req.userId).id, { kind: 'security', tag: 'sec-vault', title: 'ARCHIVIO', body: `${req.user.name} ha creato l'archivio documenti. Chiedigli la frase segreta di persona, non per messaggio.` });
    res.json({ vtoken: openSession(req.userId) });
  });

  // ------------------------------------------------ sblocco
  app.post('/api/vault/unlock', auth, (req, res) => {
    const v = V(), b = req.body || {};
    if (!v.setup) return res.status(400).json({ error: 'Archivio non creato' });
    const ip = ipOf(req);
    const wait = limited('vault:' + req.userId) || limited('vaultip:' + ip);
    if (wait) return res.status(429).json({ error: `Troppi tentativi sbagliati. Riprova tra ${waitMsg(wait)}.`, wait });
    let rec, wrapped, dev;
    if (b.method === 'rec') { rec = v.rec.auth; wrapped = v.rec.wrapped; }
    else if (b.method === 'dev') { dev = v.devices.find(d => d.id === b.devId && d.userId === req.userId); rec = dev?.auth; wrapped = dev?.wrapped; }
    else { rec = v.auth; wrapped = v.wrapped; }
    if (!authOk(rec, b.authKey)) {
      const n = fail('vault:' + req.userId, 60); fail('vaultip:' + ip, 60);
      log(req.userId, 'fail', b.method || 'pass');
      persist();
      if (n >= 3) notifyBoth(`${n} tentativi sbagliati di aprire l'archivio dall'account di ${req.user.name} (da ${ip}).`);
      const left = limited('vault:' + req.userId);
      return res.status(401).json({ error: left ? `Frase errata. Archivio bloccato per ${waitMsg(left)}.` : 'Frase errata', wait: left });
    }
    succeed('vault:' + req.userId); succeed('vaultip:' + ip);
    if (dev) dev.lastUsed = now();
    log(req.userId, 'unlock', b.method || 'pass');
    persist();
    res.json({ vtoken: openSession(req.userId), wrapped });
  });
  app.post('/api/vault/lock', auth, (req, res) => { sessions.delete(th(req.headers['x-vault'] || '')); res.json({ ok: true }); });

  // ------------------------------------------------ documenti
  app.get('/api/vault/docs', auth, vauth, (req, res) => {
    const v = V();
    res.json({ docs: v.docs, folders: v.folders, trash: v.trash, ftrash: v.ftrash, log: v.log.slice(0, 100), usage: { used: used(), cap: CAP } });
  });
  app.post('/api/vault/blob/:id', auth, vauth, express.raw({ type: 'application/octet-stream', limit: MAX_FILE }), async (req, res) => {
    const id = req.params.id;
    if (!HEX32.test(id) || !Buffer.isBuffer(req.body) || req.body.length < 29) return res.status(400).json({ error: 'File non valido' });
    if (pending.has(id) || V().docs.some(d => d.fileId === id) || V().trash.some(d => d.fileId === id)) return res.status(409).json({ error: 'Già presente' });
    if (used() + req.body.length > CAP) return res.status(413).json({ error: 'Spazio dell’archivio esaurito' });
    try { await store.putBlob(id, req.body); } catch (e) { console.error('blob', e); return res.status(500).json({ error: 'Salvataggio non riuscito' }); }
    pending.set(id, { size: req.body.length, ts: now(), u: req.userId });
    res.json({ ok: true, size: req.body.length });
  });
  app.post('/api/vault/docs', auth, vauth, (req, res) => {
    const v = V(), b = req.body || {};
    if (!HEX32.test(b.id || '') || !b64(b.meta, 24000) || !HEX32.test(b.fileId || '') || !ixOk(b.ix)) return res.status(400).json({ error: 'Dati non validi' });
    const p = pending.get(b.fileId);
    if (!p || p.u !== req.userId) return res.status(400).json({ error: 'File non caricato' });
    if (v.docs.some(d => d.id === b.id)) return res.status(409).json({ error: 'Già presente' });
    pending.delete(b.fileId);
    const doc = { id: b.id, by: req.userId, ts: now(), updated: now(), meta: b.meta, fileId: b.fileId, size: p.size, ...(b.ix ? { ix: b.ix } : {}) };
    v.docs.unshift(doc);
    log(req.userId, 'add', doc.id);
    persist(req.userId);
    res.json(doc);
  });
  app.patch('/api/vault/docs/:id', auth, vauth, (req, res) => {
    const d = V().docs.find(x => x.id === req.params.id), b = req.body || {};
    if (!d) return res.status(404).end();
    if ((b.meta !== undefined && !b64(b.meta, 24000)) || !ixOk(b.ix)) return res.status(400).json({ error: 'Dati non validi' });
    if (b.meta) { d.meta = b.meta; d.updated = now(); log(req.userId, 'edit', d.id); }
    if (b.ix) d.ix = b.ix;
    persist(req.userId);
    res.json(d);
  });
  app.delete('/api/vault/docs/:id', auth, vauth, async (req, res) => {
    const v = V(), d = v.docs.find(x => x.id === req.params.id);
    if (!d) return res.status(404).end();
    toTrash([d.id], [], req.userId);
    log(req.userId, 'trash', d.id);
    persist(req.userId);
    res.json({ ok: true });
  });
  // cartelle: nome e cartella madre sono cifrati nel "meta" (il server non vede la struttura)
  // operazioni multiple in un colpo solo: crea/aggiorna cartelle, sposta/rinomina documenti, elimina
  app.post('/api/vault/batch', auth, vauth, async (req, res) => {
    const v = V(), b = req.body || {};
    const F = Array.isArray(b.folders) ? b.folders : [], D = Array.isArray(b.docs) ? b.docs : [];
    const dD = Array.isArray(b.delDocs) ? b.delDocs : [], dF = Array.isArray(b.delFolders) ? b.delFolders : [];
    if (F.length + D.length + dD.length + dF.length > MAXB) return res.status(400).json({ error: 'Troppe operazioni insieme' });
    if (F.some(f => !HEX32.test(f.id || '') || !b64(f.meta, 4000)) || D.some(d => !HEX32.test(d.id || '') || (d.meta !== undefined && !b64(d.meta, 24000)) || !ixOk(d.ix)))
      return res.status(400).json({ error: 'Dati non validi' });
    for (const f of F) {
      const ex = v.folders.find(x => x.id === f.id);
      if (ex) { ex.meta = f.meta; ex.updated = now(); }
      else v.folders.push({ id: f.id, meta: f.meta, by: req.userId, ts: now(), updated: now() });
    }
    let edited = 0;
    for (const x of D) {
      const d = v.docs.find(y => y.id === x.id); if (!d) continue;
      if (x.meta) { d.meta = x.meta; d.updated = now(); edited++; }
      if (x.ix) d.ix = x.ix;
    }
    const t = toTrash(dD.map(String), dF.map(String), req.userId);
    if (F.length || dF.length) log(req.userId, 'folders', String(F.length + dF.length));
    if (edited) log(req.userId, 'move', String(edited));
    if (t.docs) log(req.userId, 'trash', `${t.docs} documenti`);
    persist(req.userId);
    res.json({ ok: true, deleted: t.docs });
  });
  // cestino: ripristina o elimina per sempre
  app.post('/api/vault/restore', auth, vauth, (req, res) => {
    const v = V(), b = req.body || {};
    const ds = new Set(Array.isArray(b.docs) ? b.docs.map(String) : []), fs = new Set(Array.isArray(b.folders) ? b.folders.map(String) : []);
    const rd = v.trash.filter(d => ds.has(d.id)), rf = v.ftrash.filter(f => fs.has(f.id));
    v.trash = v.trash.filter(d => !ds.has(d.id)); v.ftrash = v.ftrash.filter(f => !fs.has(f.id));
    const strip = ({ del, delBy, ...x }) => x;
    v.docs.unshift(...rd.map(strip)); v.folders.push(...rf.filter(f => !v.folders.some(x => x.id === f.id)).map(strip));
    if (rd.length || rf.length) log(req.userId, 'restore', String(rd.length + rf.length));
    persist(req.userId);
    res.json({ ok: true, docs: rd.length, folders: rf.length });
  });
  app.post('/api/vault/purge', auth, vauth, async (req, res) => {
    const v = V(), b = req.body || {};
    const ds = new Set(b.all ? v.trash.map(d => d.id) : Array.isArray(b.docs) ? b.docs.map(String) : []);
    const fs = new Set(b.all ? v.ftrash.map(f => f.id) : Array.isArray(b.folders) ? b.folders.map(String) : []);
    const gone = v.trash.filter(d => ds.has(d.id));
    v.trash = v.trash.filter(d => !ds.has(d.id)); v.ftrash = v.ftrash.filter(f => !fs.has(f.id));
    await purgeDocs(gone);
    if (gone.length) { log(req.userId, 'delete', `${gone.length} documenti`); if (gone.length >= 5) push(other(req.userId).id, { kind: 'security', tag: 'sec-vault-del', title: 'ARCHIVIO', body: `${req.user.name} ha eliminato per sempre ${gone.length} documenti dal cestino.` }); }
    persist(req.userId);
    res.json({ ok: true, deleted: gone.length });
  });
  app.get('/api/vault/blob/:id', auth, vauth, async (req, res) => {
    const d = V().docs.find(x => x.fileId === req.params.id) || V().trash.find(x => x.fileId === req.params.id);
    if (!d) return res.status(404).end();
    const buf = await store.getBlob(d.fileId).catch(() => null);
    if (!buf) return res.status(404).json({ error: 'File mancante' });
    log(req.userId, 'open', d.id);
    persist();
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).send(buf);
  });

  // ------------------------------------------------ chiavi
  app.post('/api/vault/passphrase', auth, vauth, (req, res) => {
    const v = V(), b = req.body || {};
    if (!kdfOk(b.kdf) || !b64(b.wrapped, 300) || !b64(b.authKey, 200)) return res.status(400).json({ error: 'Dati non validi' });
    Object.assign(v, { kdf: { salt: b.kdf.salt, iter: b.kdf.iter }, wrapped: b.wrapped, auth: authRecord(b.authKey) });
    log(req.userId, 'pass');
    persist();
    push(other(req.userId).id, { kind: 'security', tag: 'sec-vault', title: 'ARCHIVIO · SICUREZZA', body: `${req.user.name} ha cambiato la frase segreta dell'archivio.` });
    res.json({ ok: true });
  });
  app.post('/api/vault/recovery', auth, vauth, (req, res) => {
    const v = V(), b = req.body || {};
    if (!kdfOk(b) || !b64(b.wrapped, 300) || !b64(b.authKey, 200)) return res.status(400).json({ error: 'Dati non validi' });
    v.rec = { salt: b.salt, iter: b.iter, wrapped: b.wrapped, auth: authRecord(b.authKey) };
    log(req.userId, 'rec');
    persist();
    push(other(req.userId).id, { kind: 'security', tag: 'sec-vault', title: 'ARCHIVIO · SICUREZZA', body: `${req.user.name} ha generato un nuovo codice di recupero dell'archivio: quello vecchio non vale più.` });
    res.json({ ok: true });
  });
  app.post('/api/vault/devices', auth, vauth, (req, res) => {
    const v = V(), b = req.body || {};
    if (!b64(b.credId, 1500) || !b64(b.prfSalt, 100) || !b64(b.wrapped, 300) || !b64(b.authKey, 200)) return res.status(400).json({ error: 'Dati non validi' });
    const dev = { id: crypto.randomBytes(8).toString('hex'), userId: req.userId, name: String(b.name || 'iPhone').slice(0, 40), credId: b.credId, prfSalt: b.prfSalt, wrapped: b.wrapped, auth: authRecord(b.authKey), created: now() };
    v.devices.push(dev);
    log(req.userId, 'device', dev.name);
    persist();
    res.json({ id: dev.id });
  });
  app.delete('/api/vault/devices/:id', auth, (req, res) => {
    const v = V();
    v.devices = v.devices.filter(d => !(d.id === req.params.id && d.userId === req.userId));
    log(req.userId, 'undevice');
    persist();
    res.json({ ok: true });
  });

  // ------------------------------------------------ azzeramento
  // - con l'archivio aperto (quindi conoscendo la frase): subito
  // - con il solo PIN (frase e codice persi): parte dopo 72 ore, entrambi vengono avvisati
  //   e chiunque dei due può annullarlo. Così chi scopre il PIN non può distruggere l'archivio.
  async function doReset(u, n) {
    const v = V();
    await purgeDocs([...v.docs, ...v.trash]);
    db().vault = { setup: false, docs: [], folders: [], trash: [], ftrash: [], devices: [], log: [{ ts: now(), u, a: 'reset', d: String(n) }] };
    sessions.clear();
    persist(u);
  }
  app.post('/api/vault/reset', auth, async (req, res) => {
    const wait = limited('pin:' + req.userId);
    if (wait) return res.status(429).json({ error: `Troppi tentativi. Riprova tra ${waitMsg(wait)}.` });
    if (!checkPin((req.body || {}).pin)) { fail('pin:' + req.userId); return res.status(401).json({ error: 'PIN errato' }); }
    succeed('pin:' + req.userId);
    const v = V(), n = v.docs.length + v.trash.length;
    const s = sessions.get(th(req.headers['x-vault'] || ''));
    if (s && s.u === req.userId && s.exp > now() && s.abs > now()) {
      await doReset(req.userId, n);
      notifyBoth(`${req.user.name} ha azzerato l'archivio documenti (${n} documenti).`);
      return res.json({ ok: true, done: true });
    }
    if (!v.resetAt) {
      v.resetAt = now() + RESET_DELAY; v.resetBy = req.userId;
      log(req.userId, 'resetreq');
      persist(req.userId);
      notifyBoth(`${req.user.name} ha chiesto di AZZERARE l'archivio (${n} documenti). Avverrà tra 72 ore. Se non siete stati voi, aprite Archivio e premete Annulla.`);
    }
    res.json({ ok: true, scheduled: v.resetAt });
  });
  app.post('/api/vault/reset/cancel', auth, (req, res) => {
    const v = V();
    if (v.resetAt) {
      v.resetAt = null; v.resetBy = null;
      log(req.userId, 'resetcancel');
      persist(req.userId);
      notifyBoth(`${req.user.name} ha annullato l'azzeramento dell'archivio.`);
    }
    res.json({ ok: true });
  });
  setInterval(() => {
    const d = db(); if (!d?.vault?.resetAt || d.vault.resetAt > now()) return;
    const v = V(), n = v.docs.length + v.trash.length, by = v.resetBy;
    doReset(by, n).then(() => notifyBoth(`L'archivio documenti è stato azzerato come richiesto 72 ore fa (${n} documenti).`)).catch(e => console.error('reset', e));
  }, 60000).unref();

  // pulizia dei file caricati ma mai collegati a un documento
  async function cleanup() {
    try {
      const v = V(), old = v.trash.filter(d => now() - d.del > TRASH_DAYS * 86400000);
      if (old.length || v.ftrash.some(f => now() - f.del > TRASH_DAYS * 86400000)) {
        v.trash = v.trash.filter(d => !old.includes(d)); v.ftrash = v.ftrash.filter(f => now() - f.del <= TRASH_DAYS * 86400000);
        await purgeDocs(old); persist();
      }
      const refs = new Set([...v.docs, ...v.trash].map(d => d.fileId));
      for (const [id, p] of pending) if (now() - p.ts > 3600000) { pending.delete(id); await store.delBlob(id); }
      for (const b of await store.listBlobs()) if (!refs.has(b.id) && !pending.has(b.id) && now() - b.created > 3600000) await store.delBlob(b.id);
    } catch (e) { console.error('vault cleanup', e.message); }
  }
  setTimeout(cleanup, 30000).unref();
  setInterval(cleanup, 3600000).unref();
};
