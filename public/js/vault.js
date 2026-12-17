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

// ------------------------------------------------ scanner: foto -> pagina "documento"
async function loadImage(file) {
  if (window.createImageBitmap) { try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {} }
  const url = URL.createObjectURL(file);
  try { const img = new Image(); img.src = url; await img.decode(); return img; } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
// ritorna {canvas} già ridimensionato; enhance = scala di grigi + contrasto automatico
export async function scanPage(file, { enhance = true, rotate = 0, max = 2000 } = {}) {
  const img = await loadImage(file);
  const w0 = img.width, h0 = img.height, k = Math.min(1, max / Math.max(w0, h0));
  const w = Math.round(w0 * k), h = Math.round(h0 * k);
  const rot = ((rotate % 360) + 360) % 360, swap = rot === 90 || rot === 270;
  const c = document.createElement('canvas'); c.width = swap ? h : w; c.height = swap ? w : h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.translate(c.width / 2, c.height / 2); g.rotate(rot * Math.PI / 180); g.drawImage(img, -w / 2, -h / 2, w, h);
  if (enhance) {
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data, hist = new Uint32Array(256);
    for (let i = 0; i < p.length; i += 4) { const y = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000 | 0; p[i] = y; hist[y]++; }
    const n = p.length / 4; let lo = 0, hi = 255, acc = 0;
    for (; lo < 255; lo++) { acc += hist[lo]; if (acc > n * 0.01) break; }
    acc = 0; for (; hi > 0; hi--) { acc += hist[hi]; if (acc > n * 0.08) break; } // il bianco della carta diventa bianco pieno
    const span = Math.max(30, hi - lo);
    for (let i = 0; i < p.length; i += 4) { let v = (p[i] - lo) * 255 / span; v = v < 0 ? 0 : v > 255 ? 255 : v; v = 255 * Math.pow(v / 255, 1.25); p[i] = p[i + 1] = p[i + 2] = v; }
    g.putImageData(d, 0, 0);
  }
  img.close?.();
  return c;
}
export const canvasJpeg = (c, q = 0.72) => new Promise(r => c.toBlob(b => b.arrayBuffer().then(a => r(new Uint8Array(a))), 'image/jpeg', q));

// PDF minimale con una immagine JPEG per pagina
export function makePdf(pages) {
  const parts = [], offs = []; let len = 0;
  const put = x => { const u = typeof x === 'string' ? enc.encode(x) : x; parts.push(u); len += u.length; };
  const obj = (n, body, stream) => { offs[n] = len; put(`${n} 0 obj\n${body}\n`); if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); } put('endobj\n'); };
  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach((pg, i) => {
    const n = 3 + i * 3, W = 595, H = Math.round(595 * pg.h / pg.w);
    const cs = enc.encode(`q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${cs.length} >>`, cs);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpeg.length} >>`, pg.jpeg);
  });
  const total = 3 + pages.length * 3, xref = len;
  put(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) put(String(offs[i]).padStart(10, '0') + ' 00000 n \n');
  put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ------------------------------------------------ anteprima PDF (pdf.js, caricato solo quando serve)
let pdfjs = null;
export async function renderPdf(host, bytes) {
  if (!pdfjs) {
    pdfjs = await import('/vendor/pdfjs/legacy/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  }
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
