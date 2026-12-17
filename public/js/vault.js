import * as DV from './docview.js';
// Archivio: cifratura sul dispositivo (WebCrypto), Face ID (passkey + PRF), scanner e anteprima.
// Nulla di quanto è qui lascia il telefono in chiaro: al server vanno solo byte cifrati.
const enc = new TextEncoder(), dec = new TextDecoder();
const subtle = crypto.subtle;

export const b64e = u8 => { let s = ''; const a = new Uint8Array(u8); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
export const b64d = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
const b64u = u8 => b64e(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const rand = n => crypto.getRandomValues(new Uint8Array(n));
export const randHex = n => [...rand(n)].map(b => b.toString(16).padStart(2, '0')).join('');
export const KDF_ITER = 600000;

// segreto (frase o codice) -> 512 bit: metà chiave che cifra la chiave dell'archivio, metà chiave di accesso per il server
async function split(bits) {
  const u = new Uint8Array(bits);
  const kek = await subtle.importKey('raw', u.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { kek, authKey: b64e(u.slice(32)) };
}
export async function deriveSecret(secret, saltB64, iter) {
  const base = await subtle.importKey('raw', enc.encode(secret.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return split(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64d(saltB64), iterations: iter }, base, 512));
}
async function derivePrf(prf) {
  const base = await subtle.importKey('raw', prf, 'HKDF', false, ['deriveBits']);
  return split(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('missioni-archivio-v1') }, base, 512));
}
async function seal(key, data, aad) {
  const iv = rand(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, ...(aad ? { additionalData: enc.encode(aad) } : {}) }, key, data);
  const out = new Uint8Array(12 + ct.byteLength); out.set(iv); out.set(new Uint8Array(ct), 12);
  return out;
}
async function open(key, buf, aad) {
  const u = new Uint8Array(buf);
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), ...(aad ? { additionalData: enc.encode(aad) } : {}) }, key, u.subarray(12)));
}
export const wrap = async (kek, mk) => b64e(await seal(kek, mk, 'mk'));
export const unwrap = async (kek, w) => open(kek, b64d(w), 'mk');

// ------------------------------------------------ sessione aperta (solo in memoria)
let MK = null, MKraw = null;
export const isOpen = () => !!MK;
export async function setMaster(raw) { MKraw = new Uint8Array(raw); MK = await subtle.importKey('raw', MKraw, 'AES-GCM', false, ['encrypt', 'decrypt']); }
export function closeMaster() { if (MKraw) MKraw.fill(0); MK = null; MKraw = null; }
export const masterRaw = () => MKraw;
export const encBytes = (data, aad) => seal(MK, data, aad);
export const decBytes = (buf, aad) => open(MK, buf, aad);
export const encMeta = async (obj, id) => b64e(await seal(MK, enc.encode(JSON.stringify(obj)), 'meta:' + id));
export const decMeta = async (s, id) => JSON.parse(dec.decode(await open(MK, b64d(s), 'meta:' + id)));

// codice di recupero: 20 caratteri senza ambiguità (≈100 bit)
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function recoveryCode() { return [...rand(20)].map(b => ALPHA[b % 32]).join('').match(/.{4}/g).join('-'); }
export const normRec = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1');

// robustezza indicativa della frase
export function strength(p) {
  if (!p) return { score: 0, label: '' };
  const words = p.trim().split(/\s+/).filter(w => w.length >= 3).length;
  let pool = 0; if (/[a-z]/.test(p)) pool += 26; if (/[A-Z]/.test(p)) pool += 26; if (/\d/.test(p)) pool += 10; if (/[^a-zA-Z0-9]/.test(p)) pool += 20;
  let bits = p.length * Math.log2(pool || 1) * 0.6; if (words >= 4) bits = Math.max(bits, words * 11);
  if (/^(.)\1+$/.test(p) || /123456|password|qwerty/i.test(p)) bits = 10;
  const score = bits < 35 ? 1 : bits < 50 ? 2 : bits < 65 ? 3 : 4;
  return { score, label: ['', 'Debole', 'Discreta', 'Buona', 'Ottima'][score] };
}

// ------------------------------------------------ Face ID / Touch ID (passkey con estensione PRF)
export const passkeySupported = () => !!(window.PublicKeyCredential && navigator.credentials?.create);
async function prfGet(credId, prfSalt) {
  const a = await navigator.credentials.get({ publicKey: {
    challenge: rand(32), rpId: location.hostname, userVerification: 'required', timeout: 60000,
    allowCredentials: [{ type: 'public-key', id: b64d(credId) }],
    extensions: { prf: { eval: { first: b64d(prfSalt) } } },
  } });
  const r = a?.getClientExtensionResults?.().prf?.results?.first;
  if (!r) throw new Error('Questo dispositivo non supporta lo sblocco con Face ID per l’archivio (serve iOS 18 o successivo).');
  return new Uint8Array(r);
}
export async function passkeyCreate(userName) {
  const prfSalt = b64e(rand(32));
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: 'Missioni · Archivio', id: location.hostname },
    user: { id: rand(16), name: `${userName} · archivio`, displayName: `${userName} · archivio` },
    challenge: rand(32), timeout: 60000,
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    extensions: { prf: { eval: { first: b64d(prfSalt) } } },
  } });
  const credId = b64u(new Uint8Array(cred.rawId));
  const ext = cred.getClientExtensionResults?.().prf;
  if (ext && ext.enabled === false) throw new Error('Questo dispositivo non supporta lo sblocco con Face ID per l’archivio (serve iOS 18 o successivo).');
  const prf = ext?.results?.first ? new Uint8Array(ext.results.first) : await prfGet(credId, prfSalt);
  const { kek, authKey } = await derivePrf(prf);
  return { credId, prfSalt, authKey, wrapped: await wrap(kek, MKraw) };
}
export async function passkeyUnlock(dev) {
  const prf = await prfGet(dev.credId, dev.prfSalt);
  return derivePrf(prf); // {kek, authKey}
}

// ------------------------------------------------ scanner: foto -> foglio raddrizzato e pulito
async function loadImage(file) {
  if (window.createImageBitmap) { try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {} }
  const url = URL.createObjectURL(file);
  try { const img = new Image(); img.src = url; await img.decode(); return img; } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const ctx2d = c => c.getContext('2d', { willReadFrequently: true });
// foto originale (orientata) ridotta a una dimensione lavorabile
export async function loadSource(file, max = 2600) {
  const img = await loadImage(file);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = mkCanvas(img.width * k, img.height * k);
  ctx2d(c).drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  return c;
}
export function rotateCanvas(c, deg) {
  const r = ((deg % 360) + 360) % 360; if (!r) return c;
  const sw = r === 90 || r === 270, o = mkCanvas(sw ? c.height : c.width, sw ? c.width : c.height), g = ctx2d(o);
  g.translate(o.width / 2, o.height / 2); g.rotate(r * Math.PI / 180); g.drawImage(c, -c.width / 2, -c.height / 2);
  return o;
}
// trova i 4 angoli del foglio (carta chiara su sfondo più scuro); se non è chiaro, tutta la foto
export function detectQuad(c) {
  const W = c.width, H = c.height, full = [[0, 0], [W, 0], [W, H], [0, H]];
  const k = 320 / Math.max(W, H), w = Math.round(W * k), h = Math.round(H * k);
  const t = mkCanvas(w, h), g = ctx2d(t); g.drawImage(c, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data, N = w * h, gray = new Float32Array(N);
  for (let i = 0; i < N; i++) gray[i] = (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000;
  // sfocatura leggera
  const bl = new Float32Array(N);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { let s = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += gray[(y + dy) * w + x + dx]; bl[y * w + x] = s / 9; }
  // soglia di Otsu
  const hist = new Array(256).fill(0); for (let i = 0; i < N; i++) hist[bl[i] | 0]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 128;
  for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = N - wB; if (!wF) break; sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = i; } }
  // componente chiara più grande
  const lab = new Int32Array(N), stack = new Int32Array(N); let bestLab = 0, bestArea = 0, cur = 0;
  for (let i = 0; i < N; i++) {
    if (lab[i] || bl[i] <= th) continue;
    cur++; let sp = 0, area = 0; stack[sp++] = i; lab[i] = cur;
    while (sp) {
      const p = stack[--sp]; area++; const x = p % w, y = (p / w) | 0;
      if (x > 0 && !lab[p - 1] && bl[p - 1] > th) { lab[p - 1] = cur; stack[sp++] = p - 1; }
      if (x < w - 1 && !lab[p + 1] && bl[p + 1] > th) { lab[p + 1] = cur; stack[sp++] = p + 1; }
      if (y > 0 && !lab[p - w] && bl[p - w] > th) { lab[p - w] = cur; stack[sp++] = p - w; }
      if (y < h - 1 && !lab[p + w] && bl[p + w] > th) { lab[p + w] = cur; stack[sp++] = p + w; }
    }
    if (area > bestArea) { bestArea = area; bestLab = cur; }
  }
  if (bestArea < N * 0.12 || bestArea > N * 0.96) return full;
  let tl = [0, 0, Infinity], tr = [0, 0, -Infinity], br = [0, 0, -Infinity], bL = [0, 0, Infinity];
  for (let i = 0; i < N; i++) {
    if (lab[i] !== bestLab) continue;
    const x = i % w, y = (i / w) | 0;
    if (x + y < tl[2]) tl = [x, y, x + y]; if (x + y > br[2]) br = [x, y, x + y];
    if (x - y > tr[2]) tr = [x, y, x - y]; if (x - y < bL[2]) bL = [x, y, x - y];
  }
  const q = [tl, tr, br, bL].map(([x, y]) => [Math.min(W, Math.max(0, (x + 0.5) / k)), Math.min(H, Math.max(0, (y + 0.5) / k))]);
  const area = Math.abs(q.reduce((a, p, i) => { const n = q[(i + 1) % 4]; return a + p[0] * n[1] - n[0] * p[1]; }, 0) / 2);
  return area < W * H * 0.1 ? full : q;
}
// raddrizza il quadrilatero in un rettangolo (omografia quadrato -> quadrilatero, campionamento bilineare)
export function warp(c, q, max = 2000) {
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = Math.max(d(q[0], q[1]), d(q[3], q[2])), H = Math.max(d(q[0], q[3]), d(q[1], q[2]));
  const k = Math.min(1.2, max / Math.max(W, H)); W = Math.round(W * k); H = Math.round(H * k);
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  let a, b, cc, dd, e, f, gg = 0, hh = 0;
  if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) { a = x1 - x0; b = x3 - x0; cc = x0; dd = y1 - y0; e = y3 - y0; f = y0; }
  else { const det = dx1 * dy2 - dx2 * dy1; gg = (dx3 * dy2 - dx2 * dy3) / det; hh = (dx1 * dy3 - dx3 * dy1) / det; a = x1 - x0 + gg * x1; b = x3 - x0 + hh * x3; cc = x0; dd = y1 - y0 + gg * y1; e = y3 - y0 + hh * y3; f = y0; }
  const sw = c.width, sh = c.height, src = ctx2d(c).getImageData(0, 0, sw, sh).data;
  const o = mkCanvas(W, H), og = ctx2d(o), out = og.createImageData(W, H), od = out.data;
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W, den = gg * u + hh * v + 1;
      let sx = (a * u + b * v + cc) / den - 0.5, sy = (dd * u + e * v + f) / den - 0.5;
      if (sx < 0) sx = 0; if (sy < 0) sy = 0; if (sx > sw - 1.001) sx = sw - 1.001; if (sy > sh - 1.001) sy = sh - 1.001;
      const ix = sx | 0, iy = sy | 0, fx = sx - ix, fy = sy - iy, p = (iy * sw + ix) * 4, q2 = p + sw * 4, oi = (y * W + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = src[p + ch] + (src[p + 4 + ch] - src[p + ch]) * fx, bot = src[q2 + ch] + (src[q2 + 4 + ch] - src[q2 + ch]) * fx;
        od[oi + ch] = top + (bot - top) * fy;
      }
      od[oi + 3] = 255;
    }
  }
  og.putImageData(out, 0, 0);
  return o;
}
// filtro: 'doc' = carta bianca e testo nero (corregge ombre), 'color' = colori con carta bianca, 'photo' = originale
export function filterPage(c, mode = 'doc') {
  if (mode === 'photo') return c;
  const W = c.width, H = c.height, g = ctx2d(c), img = g.getImageData(0, 0, W, H), p = img.data, N = W * H;
  const gray = new Float32Array(N);
  for (let i = 0; i < N; i++) gray[i] = (p[i * 4] * 299 + p[i * 4 + 1] * 587 + p[i * 4 + 2] * 114) / 1000;
  // stima dell'illuminazione della carta: massimi locali su blocchi, poi sfocati
  const S = Math.max(8, Math.round(Math.max(W, H) / 60)), bw = Math.ceil(W / S), bh = Math.ceil(H / S);
  let bg = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const vals = [];
    for (let y = by * S; y < Math.min(H, by * S + S); y += 2) for (let x = bx * S; x < Math.min(W, bx * S + S); x += 2) vals.push(gray[y * W + x]);
    vals.sort((m, n) => m - n); bg[by * bw + bx] = vals[Math.floor(vals.length * 0.92)] || 255;
  }
  for (let pass = 0; pass < 2; pass++) { // dilatazione: toglie il testo dalla stima
    const nb = new Float32Array(bg.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { let m = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < bh && xx >= 0 && xx < bw) m = Math.max(m, bg[yy * bw + xx]); } nb[y * bw + x] = m; }
    bg = nb;
  }
  for (let pass = 0; pass < 2; pass++) { // sfocatura
    const nb = new Float32Array(bg.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { let s = 0, n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < bh && xx >= 0 && xx < bw) { s += bg[yy * bw + xx]; n++; } } nb[y * bw + x] = s / n; }
    bg = nb;
  }
  const bgAt = (x, y) => {
    const fx = Math.min(bw - 1, Math.max(0, x / S - 0.5)), fy = Math.min(bh - 1, Math.max(0, y / S - 0.5));
    const ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy, ix1 = Math.min(bw - 1, ix + 1), iy1 = Math.min(bh - 1, iy + 1);
    const t = bg[iy * bw + ix] * (1 - ax) + bg[iy * bw + ix1] * ax, b = bg[iy1 * bw + ix] * (1 - ax) + bg[iy1 * bw + ix1] * ax;
    return Math.max(40, t * (1 - ay) + b * ay);
  };
  if (mode === 'color') {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, k = 255 / bgAt(x, y); for (let ch = 0; ch < 3; ch++) { const v = (p[i + ch] * k - 20) * 1.08; p[i + ch] = v < 0 ? 0 : v > 255 ? 255 : v; } }
  } else {
    const norm = new Float32Array(N), hist = new Uint32Array(256);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; let v = gray[i] * 255 / bgAt(x, y); v = v > 255 ? 255 : v; norm[i] = v; hist[v | 0]++; }
    let lo = 0, acc = 0; for (; lo < 200; lo++) { acc += hist[lo]; if (acc > N * 0.005) break; }
    const hi = 232, span = Math.max(40, hi - lo);
    for (let i = 0; i < N; i++) { let v = (norm[i] - lo) / span; v = v < 0 ? 0 : v > 1 ? 1 : v; v = 255 * Math.pow(v, 1.6); p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = v; }
  }
  g.putImageData(img, 0, 0);
  return c;
}
export const canvasJpeg = (c, q = 0.72) => new Promise(r => c.toBlob(b => b.arrayBuffer().then(a => r(new Uint8Array(a))), 'image/jpeg', q));
export function thumb(c, size = 260) {
  const k = size / Math.max(c.width, c.height), t = mkCanvas(c.width * k, c.height * k);
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return t.toDataURL('image/jpeg', 0.75);
}

// ------------------------------------------------ OCR (Tesseract, gira sul telefono: il testo non esce in chiaro)
let tess = null, tessBusy = Promise.resolve();
async function ocrWorker(onProgress) {
  if (!tess) {
    const T = (await import('/vendor/tesseract/tesseract.esm.min.js')).default;
    tess = await T.createWorker('ita', 1, {
      workerPath: '/vendor/tesseract/worker.min.js', corePath: '/vendor/tesseract-core/', langPath: '/vendor/tesseract-lang',
      workerBlobURL: false, logger: m => tess?._onp?.(m),
    });
  }
  tess._onp = onProgress;
  return tess;
}
// ritorna {text, lines:[{x0,y0,x1,y1, words:[{t,x0,y0,x1,y1}]}]} in pixel dell'immagine
export function ocr(c, onProgress) {
  const run = async () => {
    const w = await ocrWorker(onProgress);
    const { data } = await w.recognize(c, {}, { text: true, blocks: true });
    const lines = [];
    for (const b of data.blocks || []) for (const par of b.paragraphs || []) for (const l of par.lines || []) {
      const words = (l.words || []).filter(x => x.text?.trim() && x.confidence > 25).map(x => ({ t: x.text.trim(), ...x.bbox }));
      if (words.length) lines.push({ ...l.bbox, words });
    }
    return { text: (data.text || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim(), lines };
  };
  const p = tessBusy.then(run, run);
  tessBusy = p.catch(() => {});
  return p;
}

// PDF con un'immagine JPEG per pagina e (se c'è) testo invisibile sopra: si può cercare e selezionare
const WIN = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
const pdfStr = t => '(' + [...t].map(ch => { const c = ch.charCodeAt(0); const v = WIN[ch] ?? (c < 256 && c >= 32 ? c : 63); const s = String.fromCharCode(v); return s === '(' || s === ')' || s === '\\' ? '\\' + s : s; }).join('') + ')';
const latin1 = s => Uint8Array.from(s, ch => ch.charCodeAt(0) & 255);
export function makePdf(pages, title = '') {
  const parts = [], offs = []; let len = 0;
  const put = x => { const u = typeof x === 'string' ? latin1(x) : x; parts.push(u); len += u.length; };
  const obj = (n, body, stream) => { offs[n] = len; put(`${n} 0 obj\n${body}\n`); if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); } put('endobj\n'); };
  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const kids = pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  obj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  pages.forEach((pg, i) => {
    const n = 4 + i * 3, W = 595.28, H = +(W * pg.h / pg.w).toFixed(2), s = W / pg.w;
    let cs = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    if (pg.lines?.length) {
      cs += '\nBT 3 Tr';
      for (const l of pg.lines) {
        const fs = Math.max(2, (l.y1 - l.y0) * s * 0.85);
        for (const w of l.words) {
          const x = w.x0 * s, y = H - l.y1 * s + fs * 0.18, target = (w.x1 - w.x0) * s, tz = Math.max(20, Math.min(400, target / (w.t.length * fs * 0.52) * 100));
          cs += `\n/F1 ${fs.toFixed(2)} Tf ${tz.toFixed(1)} Tz 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm ${pdfStr(w.t + ' ')} Tj`;
        }
      }
      cs += '\nET';
    }
    const csb = latin1(cs);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${csb.length} >>`, csb);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>`, pg.jpeg);
  });
  const total = 4 + pages.length * 3, info = total;
  obj(info, `<< /Producer (Missioni) ${title ? `/Title ${pdfStr(title)}` : ''} >>`);
  const xref = len;
  put(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= total; i++) put(String(offs[i]).padStart(10, '0') + ' 00000 n \n');
  put(`trailer\n<< /Size ${total + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ------------------------------------------------ ZIP (cartelle compresse dall'app File di iPhone)
async function inflate(u8) {
  const ds = new DecompressionStream('deflate-raw');
  return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(ds)).arrayBuffer());
}
export async function readZip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let e = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('File ZIP non valido');
  const count = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  const out = [], utf = new TextDecoder('utf-8', { fatal: true }), l1 = new TextDecoder('latin1');
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const nb = u8.subarray(p + 46, p + 46 + nlen); let name; try { name = utf.decode(nb); } catch { name = l1.decode(nb); }
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/') || /(^|\/)(__MACOSX|\.DS_Store$|\._)/.test(name)) continue;
    const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    const comp = u8.subarray(start, start + csize);
    out.push({ path: name, get: () => method === 0 ? Promise.resolve(comp.slice()) : method === 8 ? inflate(comp) : Promise.reject(new Error('Compressione non supportata')) });
  }
  return out;
}

// ------------------------------------------------ testo per la ricerca
export const normTxt = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const xmlText = x => x.replace(/<\/(w:p|a:p|text:p|row)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ');
// estrae il testo da PDF (o lo legge con OCR se è una scansione), immagini, Word/Excel/PowerPoint, testo
export async function extractText(bytes, mime, name, { ocrPages = 8, onProgress, depth = 0 } = {}) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  try {
    const kind = await DV.sniff(bytes, name, mime);
    if (kind === 'pdf') {
      const pj = await loadPdfjs();
      const doc = await pj.getDocument({ data: bytes.slice(), isEvalSupported: false, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/' }).promise;
      let txt = '';
      for (let i = 1; i <= Math.min(doc.numPages, 200); i++) {
        const tc = await (await doc.getPage(i)).getTextContent();
        txt += tc.items.map(it => it.str + (it.hasEOL ? '\n' : ' ')).join('') + '\n';
      }
      if (txt.replace(/\s/g, '').length > 25 * Math.min(doc.numPages, 3) || !ocrPages) return txt;
      let o = ''; // PDF scansionato: lettura con OCR delle prime pagine
      for (let i = 1; i <= Math.min(doc.numPages, ocrPages); i++) {
        onProgress?.(`Lettura pagina ${i}/${Math.min(doc.numPages, ocrPages)}…`);
        const page = await doc.getPage(i), vp0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: Math.min(3, 1800 / vp0.width) });
        const c = mkCanvas(vp.width, vp.height); await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        o += (await ocr(c)).text + '\n';
      }
      return o;
    }
    if (kind === 'image') { if (!ocrPages) return ''; onProgress?.('Lettura del testo…'); const c = await loadSource(new Blob([bytes], { type: /^image\//.test(mime) ? mime : 'image/jpeg' }), 2000); return (await ocr(c)).text; }
    if (['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'].includes(kind)) {
      const files = await readZip(bytes);
      const want = files.filter(f => /^(word\/document|word\/header\d*|word\/footer\d*|xl\/sharedStrings|ppt\/slides\/slide\d+|content)\.xml$/.test(f.path));
      let t = ''; for (const f of want) t += xmlText(dec.decode(await f.get())) + '\n';
      return t;
    }
    // PDF/Word firmati digitalmente (.p7m): si legge il documento contenuto
    if (kind === 'p7m' && depth < 3) { const { content } = DV.unwrapP7m(bytes); return extractText(content, '', name.replace(/\.p7m$/i, ''), { ocrPages, onProgress, depth: depth + 1 }); }
    if (kind === 'doc') return DV.docText(bytes);
    if (kind === 'xls') return DV.xlsSheets(bytes).map(sh => sh.name + '\n' + sh.rows.map(r => r.map(x => x ?? '').join('\t')).join('\n')).join('\n');
    if (kind === 'rtf') return DV.rtfText(bytes);
    if (kind === 'eml') { const m = DV.emlParse(bytes); return [m.subject, m.from, m.to, m.text].join('\n'); }
    if (kind === 'iwork') {
      const p = await DV.iworkPreview(bytes);
      if (p.pdf) return extractText(p.pdf, 'application/pdf', 'Preview.pdf', { ocrPages, onProgress, depth: depth + 1 });
      if (p.jpg && ocrPages) return extractText(p.jpg, 'image/jpeg', 'preview.jpg', { ocrPages, onProgress, depth: depth + 1 });
      return '';
    }
    if (kind === 'text' || ['txt', 'csv', 'md', 'json', 'xml', 'html'].includes(ext)) return dec.decode(bytes.subarray(0, 400000));
  } catch (e) { console.warn('estrazione testo', e); }
  return '';
}
export async function packText(t) {
  const u = enc.encode(String(t || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 120000));
  if (!window.CompressionStream) return Uint8Array.from([0, ...u]);
  const z = new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  const out = new Uint8Array(z.length + 1); out[0] = 1; out.set(z, 1); return out;
}
export async function unpackText(u) {
  if (!u.length) return '';
  if (u[0] === 0) return dec.decode(u.subarray(1));
  return dec.decode(new Uint8Array(await new Response(new Blob([u.subarray(1)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()));
}
export const encIndex = async (text, id) => b64e(await seal(MK, await packText(text), 'ix:' + id));
export const decIndex = async (s, id) => unpackText(await open(MK, b64d(s), 'ix:' + id));
export const encFolder = async (obj, id) => b64e(await seal(MK, enc.encode(JSON.stringify(obj)), 'folder:' + id));
export const decFolder = async (s, id) => JSON.parse(dec.decode(await open(MK, b64d(s), 'folder:' + id)));

// ------------------------------------------------ anteprima PDF (pdf.js, caricato solo quando serve)
let pdfjs = null;
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('/vendor/pdfjs/legacy/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  }
  return pdfjs;
}
export async function renderPdf(host, bytes) {
  await loadPdfjs();
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/' }).promise;
  const W = host.clientWidth || 360, dpr = Math.min(2, devicePixelRatio || 1);
  for (let i = 1; i <= doc.numPages; i++) {
    if (!host.isConnected) break;
    const page = await doc.getPage(i);
    const vp0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: W / vp0.width * dpr });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; c.style.width = '100%';
    host.appendChild(c);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  }
  return doc.numPages;
}
