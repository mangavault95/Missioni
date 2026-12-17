// Visualizzatore documenti dentro l'app (niente download): Word (.docx e il vecchio .doc),
// PDF firmati digitalmente (.p7m), RTF, OpenDocument, Excel, PowerPoint, Pages/Numbers/Keynote, email.
// Il contenuto dei file NON è affidabile: la pagina si costruisce solo con createElement/textContent,
// mai con innerHTML, così un documento malevolo non può eseguire codice.
import { readZip, renderPdf } from './vault.js';

const utf8 = new TextDecoder('utf-8'), cp1252 = new TextDecoder('windows-1252'), latin1 = new TextDecoder('latin1');
const extOf = name => ((name || '').toLowerCase().match(/\.([a-z0-9]{1,6})$/) || [])[1] || '';
const startsWith = (u, arr, at = 0) => arr.every((b, i) => u[at + i] === b);
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// ------------------------------------------------ riconoscimento del tipo (dal contenuto, non dal nome)
export async function sniff(u8, name = '', mime = '') {
  const ext = extOf(name);
  if (startsWith(u8, [0x25, 0x50, 0x44, 0x46])) return 'pdf';
  if (startsWith(u8, [0xff, 0xd8, 0xff]) || startsWith(u8, [0x89, 0x50, 0x4e, 0x47]) || startsWith(u8, [0x47, 0x49, 0x46, 0x38]) || (startsWith(u8, [0x52, 0x49, 0x46, 0x46]) && startsWith(u8, [0x57, 0x45, 0x42, 0x50], 8))) return 'image';
  if (startsWith(u8, [0x66, 0x74, 0x79, 0x70], 4)) return 'image'; // HEIC/HEIF
  if (startsWith(u8, [0x7b, 0x5c, 0x72, 0x74, 0x66])) return 'rtf';
  if (startsWith(u8, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    try { const c = cfb(u8); return c.has('WordDocument') ? 'doc' : c.has('Workbook') || c.has('Book') ? 'xls' : c.has('PowerPoint Document') ? 'ppt' : 'ole'; } catch { return 'ole'; }
  }
  if (startsWith(u8, [0x50, 0x4b, 0x03, 0x04])) {
    try {
      const files = await readZip(u8), has = re => files.some(f => re.test(f.path));
      if (has(/^word\/document\.xml$/)) return 'docx';
      if (has(/^xl\/workbook\.xml$/)) return 'xlsx';
      if (has(/^ppt\/presentation\.xml$/)) return 'pptx';
      const mt = files.find(f => f.path === 'mimetype');
      if (mt) { const t = utf8.decode(await mt.get()); if (/opendocument\.text/.test(t)) return 'odt'; if (/opendocument\.spreadsheet/.test(t)) return 'ods'; if (/opendocument\.presentation/.test(t)) return 'odp'; }
      if (has(/^(QuickLook\/(Preview\.pdf|Thumbnail\.jpg)|preview\.jpg|Index\/Document\.iwa)$/)) return 'iwork';
      return 'zip';
    } catch { return 'zip'; }
  }
  if (ext === 'p7m' || /pkcs7/.test(mime) || (u8[0] === 0x30 && (u8[1] === 0x80 || u8[1] >= 0x81))) {
    if (u8[0] === 0x30) return 'p7m';
    if (/^\s*(-----BEGIN|M[IC])/.test(latin1.decode(u8.subarray(0, 40)))) return 'p7m';
  }
  if (ext === 'eml' || /rfc822/.test(mime)) return 'eml';
  if (/^text\//.test(mime) || ['txt', 'csv', 'md', 'json', 'xml', 'log'].includes(ext)) return 'text';
  if (['docx', 'doc', 'rtf', 'odt', 'xlsx', 'xls', 'pptx', 'ods', 'odp', 'pages', 'numbers', 'key'].includes(ext)) return ext === 'pages' || ext === 'numbers' || ext === 'key' ? 'iwork' : ext;
  if (/^image\//.test(mime)) return 'image';
  if (/pdf/.test(mime) || ext === 'pdf') return 'pdf';
  // testo semplice senza estensione nota?
  const head = u8.subarray(0, 2000); let bin = 0; for (const b of head) if (b < 9 || (b > 13 && b < 32)) bin++;
  return head.length && bin / head.length < 0.01 ? 'text' : '';
}

// ------------------------------------------------ DER/BER (firme .p7m)
function ber(u8, p) {
  const t = u8[p]; let q = p + 1, l = u8[q++];
  const node = { t, s: 0, ce: 0, e: 0, kids: null };
  if (l === 0x80) {
    node.s = q; node.kids = []; let r = q, guard = 0;
    while (!(u8[r] === 0 && u8[r + 1] === 0)) { if (r >= u8.length || guard++ > 100000) throw new Error('BER'); const k = ber(u8, r); node.kids.push(k); r = k.e; }
    node.ce = r; node.e = r + 2; return node;
  }
  if (l & 0x80) { let n = l & 0x7f; l = 0; while (n--) l = l * 256 + u8[q++]; }
  node.s = q; node.ce = node.e = q + l;
  if (node.e > u8.length) throw new Error('DER');
  if (t & 0x20) { node.kids = []; let r = q; while (r < node.ce) { const k = ber(u8, r); node.kids.push(k); r = k.e; } }
  return node;
}
function octets(u8, n) {
  if (!n.kids) return u8.subarray(n.s, n.ce);
  const parts = n.kids.map(k => octets(u8, k)), out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
function derString(u8, n) {
  const b = u8.subarray(n.s, n.ce);
  if (n.t === 0x1e) { let s = ''; for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b[i] << 8 | b[i + 1]); return s; }
  return n.t === 0x14 ? latin1.decode(b) : utf8.decode(b);
}
function nameAttr(u8, nameSeq, oidLast) {
  for (const set of nameSeq.kids || []) for (const atv of set.kids || []) {
    const [oid, val] = atv.kids || [];
    if (oid?.t === 0x06 && oid.ce - oid.s === 3 && u8[oid.s] === 0x55 && u8[oid.s + 1] === 0x04 && u8[oid.s + 2] === oidLast && val) return derString(u8, val);
  }
  return '';
}
export function unwrapP7m(u8) {
  if (u8[0] !== 0x30) { // versione in base64 (a volte con intestazioni PEM)
    const txt = latin1.decode(u8).replace(/-----[^-]+-----/g, '').replace(/[^A-Za-z0-9+/=]/g, '');
    const bin = atob(txt); u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  }
  const root = ber(u8, 0);
  const sd = root.kids[1].kids[0];
  const encap = sd.kids.find(k => k.t === 0x30 && k.kids?.[0]?.t === 0x06);
  const holder = encap.kids.find(k => k.t === 0xa0);
  if (!holder) throw new Error('La firma non contiene il documento (firma "staccata")');
  const content = octets(u8, holder.kids[0]);
  const signers = [];
  const certs = sd.kids.find((k, i) => i > 2 && k.t === 0xa0);
  for (const c of certs?.kids || []) {
    try {
      const tbs = c.kids[0], off = tbs.kids[0].t === 0xa0 ? 1 : 0, subj = tbs.kids[4 + off], validity = tbs.kids[3 + off];
      const cn = nameAttr(u8, subj, 0x03) || [nameAttr(u8, subj, 0x2a), nameAttr(u8, subj, 0x04)].filter(Boolean).join(' ');
      // certificati delle autorità (CA) esclusi: hanno l'estensione basicConstraints CA=true, qui basta l'euristica del nome
      if (cn && !/\b(CA|Certification|Authority|Root|Qualified|TSA|Time ?Stamp)\b/i.test(cn)) signers.push({ cn, org: nameAttr(u8, subj, 0x0a), until: derString(u8, validity.kids[1]) });
    } catch {}
  }
  return { content, signers };
}

// ------------------------------------------------ OLE (vecchi file Office)
function cfb(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const ss = 1 << dv.getUint16(30, true), mss = 1 << dv.getUint16(32, true);
  const sec = id => (id + 1) * ss;
  const difat = []; for (let i = 0; i < 109; i++) difat.push(dv.getUint32(76 + i * 4, true));
  let dnext = dv.getUint32(68, true), guard = 0;
  while (dnext < 0xfffffffa && guard++ < 1000) { for (let i = 0; i < ss / 4 - 1; i++) difat.push(dv.getUint32(sec(dnext) + i * 4, true)); dnext = dv.getUint32(sec(dnext) + ss - 4, true); }
  const fat = [];
  for (const id of difat) { if (id >= 0xfffffffa) continue; const o = sec(id); for (let i = 0; i < ss / 4; i++) fat.push(dv.getUint32(o + i * 4, true)); }
  const chain = (start, table, size, base) => {
    const parts = []; let id = start, n = 0;
    while (id < 0xfffffffa && n++ < 1e6) { parts.push(base(id)); id = table[id]; }
    const out = new Uint8Array(parts.length * size); parts.forEach((p, i) => out.set(p, i * size)); return out;
  };
  const big = start => chain(start, fat, ss, id => u8.subarray(sec(id), sec(id) + ss));
  const dir = big(dv.getUint32(48, true)), ddv = new DataView(dir.buffer);
  const entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nl = ddv.getUint16(o + 64, true); if (!nl) continue;
    let name = ''; for (let i = 0; i < nl / 2 - 1; i++) name += String.fromCharCode(ddv.getUint16(o + i * 2, true));
    entries.push({ name, type: dir[o + 66], start: ddv.getUint32(o + 116, true), size: ddv.getUint32(o + 120, true) });
  }
  const root = entries.find(e => e.type === 5);
  let mini = null, minifat = null;
  const cutoff = dv.getUint32(56, true);
  const get = name => {
    const e = entries.find(x => x.name === name && x.type === 2); if (!e) return null;
    if (e.size < cutoff) {
      if (!mini) {
        mini = big(root.start);
        const mf = big(dv.getUint32(60, true)), mdv = new DataView(mf.buffer); minifat = []; for (let i = 0; i < mf.length / 4; i++) minifat.push(mdv.getUint32(i * 4, true));
      }
      return chain(e.start, minifat, mss, id => mini.subarray(id * mss, id * mss + mss)).subarray(0, e.size);
    }
    return big(e.start).subarray(0, e.size);
  };
  return { has: n => entries.some(e => e.name === n), get };
}
// testo di un .doc (Word 97-2003) dalla "piece table"
export function docText(u8) {
  const c = cfb(u8), wd = c.get('WordDocument');
  const dv = new DataView(wd.buffer, wd.byteOffset, wd.byteLength);
  if (dv.getUint16(0, true) !== 0xa5ec) throw new Error('Non è un documento Word');
  const flags = dv.getUint16(10, true);
  if (flags & 0x0100) throw new Error('Documento Word protetto da password');
  const tbl = c.get(flags & 0x0200 ? '1Table' : '0Table');
  const csw = dv.getUint16(32, true), cslwAt = 34 + csw * 2, cslw = dv.getUint16(cslwAt, true);
  const rgLw = cslwAt + 2, ccpText = dv.getInt32(rgLw + 3 * 4, true);
  const fcLcbAt = rgLw + cslw * 4 + 2;
  const fcClx = dv.getUint32(fcLcbAt + 33 * 8, true), lcbClx = dv.getUint32(fcLcbAt + 33 * 8 + 4, true);
  const tv = new DataView(tbl.buffer, tbl.byteOffset, tbl.byteLength);
  let p = fcClx; const end = fcClx + lcbClx;
  while (p < end && tbl[p] === 0x01) p += 3 + tv.getUint16(p + 1, true);
  let out = '';
  if (tbl[p] === 0x02) {
    const lcb = tv.getUint32(p + 1, true), base = p + 5, n = (lcb - 4) / 12;
    for (let i = 0; i < n && out.length < ccpText + 10; i++) {
      const cp0 = tv.getUint32(base + i * 4, true), cp1 = tv.getUint32(base + (i + 1) * 4, true);
      const pcd = base + (n + 1) * 4 + i * 8, fc = tv.getUint32(pcd + 2, true), len = cp1 - cp0;
      if (fc & 0x40000000) { const o = (fc & 0x3fffffff) / 2; out += cp1252.decode(wd.subarray(o, o + len)); }
      else { let s = ''; for (let k = 0; k < len; k++) s += String.fromCharCode(dv.getUint16(fc + k * 2, true)); out += s; }
    }
  } else { // documento molto vecchio senza piece table: testo contiguo
    const fcMin = dv.getUint32(24, true); out = cp1252.decode(wd.subarray(fcMin, fcMin + ccpText));
  }
  out = out.slice(0, ccpText > 0 ? ccpText : undefined);
  // campi: {\x13 istruzioni \x14 risultato \x15} -> solo il risultato
  out = out.replace(/\x13[^\x13\x14\x15]*\x14/g, '').replace(/\x13[^\x13\x14\x15]*\x15/g, '').replace(/[\x13\x14\x15]/g, '');
  return out.replace(/\x07\x07/g, '\n').replace(/\x07/g, '\t').replace(/[\x0b]/g, '\n').replace(/\x0c/g, '\n\n').replace(/\r/g, '\n')
    .replace(/\x1e/g, '-').replace(/[\x00-\x08\x1f]/g, '').replace(/\n{3,}/g, '\n\n');
}

// ------------------------------------------------ RTF
export function rtfText(u8) {
  const s = latin1.decode(u8); let out = '', i = 0, uc = 1, skip = 0;
  const stack = []; let ignore = false;
  const IGN = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|headerl|headerr|footerl|footerr|themedata|colorschememapping|datastore|latentstyles|listtable|listoverridetable|rsidtbl|generator|xmlnstbl|mmathPr|fldinst)$/;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{') { stack.push({ ignore, uc }); i++; if (s.startsWith('{\\*', i - 1)) ignore = true; continue; }
    if (ch === '}') { ({ ignore, uc } = stack.pop() || { ignore: false, uc: 1 }); i++; continue; }
    if (ch === '\\') {
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?|^\\'([0-9a-fA-F]{2})|^\\(.)/s.exec(s.slice(i, i + 40));
      if (!m) { i++; continue; }
      i += m[0].length;
      if (m[3]) { if (skip) { skip--; continue; } if (!ignore) out += cp1252.decode(Uint8Array.of(parseInt(m[3], 16))); continue; }
      if (m[4]) { if (!ignore && m[4] === '~') out += '\u00a0'; else if (!ignore && /[\\{}]/.test(m[4])) out += m[4]; else if (!ignore && m[4] === '\n') out += '\n'; continue; }
      const w = m[1], n = m[2] != null ? Number(m[2]) : null;
      if (IGN.test(w)) { ignore = true; continue; }
      if (ignore) continue;
      if (w === 'par' || w === 'line' || w === 'sect' || w === 'row') out += '\n';
      else if (w === 'tab' || w === 'cell') out += '\t';
      else if (w === 'page') out += '\n\n';
      else if (w === 'uc') uc = n ?? 1;
      else if (w === 'u') { out += String.fromCharCode(n < 0 ? n + 65536 : n); skip = uc; }
      else if (w === 'emdash') out += '—'; else if (w === 'endash') out += '–'; else if (w === 'bullet') out += '•';
      else if (w === 'lquote' || w === 'rquote') out += "'"; else if (w === 'ldblquote' || w === 'rdblquote') out += '"';
      continue;
    }
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (skip) { skip--; i++; continue; }
    if (!ignore) out += ch;
    i++;
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// ------------------------------------------------ email (.eml)
const qp = s => s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
const bytesOf = s => Uint8Array.from(s, c => c.charCodeAt(0) & 255);
function decodeWords(s) {
  return s.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, cs, e, t) => {
    try { const raw = e.toLowerCase() === 'b' ? atob(t) : qp(t.replace(/_/g, ' ')); return new TextDecoder(cs).decode(bytesOf(raw)); } catch { return t; }
  });
}
function mimePart(raw) {
  const sep = raw.search(/\r?\n\r?\n/); const head = sep < 0 ? raw : raw.slice(0, sep), body = sep < 0 ? '' : raw.slice(sep).replace(/^\r?\n\r?\n/, '');
  const hd = {}; head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach(l => { const k = l.indexOf(':'); if (k > 0) hd[l.slice(0, k).toLowerCase()] = l.slice(k + 1).trim(); });
  return { hd, body };
}
function emlParse(u8) {
  const raw = latin1.decode(u8), top = mimePart(raw), atts = [];
  let text = '';
  const walk = (part, depth) => {
    const ct = part.hd['content-type'] || 'text/plain', bnd = /boundary="?([^";]+)"?/i.exec(ct);
    if (bnd && depth < 6) { for (const p of part.body.split('--' + bnd[1]).slice(1)) { if (p.startsWith('--')) break; walk(mimePart(p.replace(/^\r?\n/, '')), depth + 1); } return; }
    const cte = (part.hd['content-transfer-encoding'] || '').toLowerCase(), cs = (/charset="?([^";]+)"?/i.exec(ct) || [])[1] || 'utf-8';
    const disp = part.hd['content-disposition'] || '', fname = (/name\*?="?([^";]+)"?/i.exec(disp + ';' + ct) || [])[1];
    if (/attachment/i.test(disp) || (fname && !/^text\//i.test(ct))) { atts.push(decodeWords(fname || 'allegato')); return; }
    if (!/^text\//i.test(ct)) return;
    let b = cte === 'base64' ? atob(part.body.replace(/\s/g, '')) : cte === 'quoted-printable' ? qp(part.body) : part.body;
    try { b = new TextDecoder(cs).decode(bytesOf(b)); } catch {}
    if (/html/i.test(ct)) { if (text) return; b = new DOMParser().parseFromString(b, 'text/html').body?.innerText || b.replace(/<[^>]+>/g, ' '); }
    else if (text) return;
    text = b;
  };
  walk(top, 0);
  const H = k => decodeWords(top.hd[k] || '');
  return { from: H('from'), to: H('to'), subject: H('subject'), date: H('date'), text: text.trim(), atts };
}

// ------------------------------------------------ XML helpers
const xml = s => new DOMParser().parseFromString(s, 'application/xml');
const kids = (el, name) => [...(el?.children || [])].filter(c => !name || c.localName === name);
const kid = (el, name) => kids(el, name)[0];
const attrAny = (el, name) => { if (!el) return null; for (const a of el.attributes) if (a.localName === name) return a.value; return null; };

// ------------------------------------------------ DOCX -> pagina
async function docxRender(host, u8, urls) {
  const files = await readZip(u8), get = async p => { const f = files.find(x => x.path === p); return f ? f.get() : null; };
  const doc = xml(utf8.decode(await get('word/document.xml')));
  const relsRaw = await get('word/_rels/document.xml.rels'), rels = {};
  if (relsRaw) for (const r of xml(utf8.decode(relsRaw)).getElementsByTagName('Relationship')) rels[r.getAttribute('Id')] = r.getAttribute('Target');
  // stili: titoli e stili con grassetto/corsivo
  const styles = {};
  const stRaw = await get('word/styles.xml');
  if (stRaw) for (const st of xml(utf8.decode(stRaw)).getElementsByTagNameNS('*', 'style')) {
    const id = attrAny(st, 'styleId'), nm = attrAny(kid(st, 'name'), 'val') || '', rpr = kid(st, 'rPr');
    styles[id] = { name: nm.toLowerCase(), b: !!kid(rpr, 'b') && attrAny(kid(rpr, 'b'), 'val') !== '0', i: !!kid(rpr, 'i'), num: !!kid(kid(st, 'pPr'), 'numPr') || /^list (bullet|number)/i.test(nm) };
  }
  const page = h('div', 'vw-doc'); host.appendChild(page);
  let text = '';
  const media = async target => {
    const p = ('word/' + target).replace(/\/[^/]+\/\.\.\//g, '/');
    const b = await get(p); if (!b) return null;
    const e = extOf(p), type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[e];
    if (!type) return null;
    const url = URL.createObjectURL(new Blob([b], { type })); urls.push(url); return url;
  };
  async function runs(parent, out, inherit = {}) {
    for (const n of kids(parent)) {
      const ln = n.localName;
      if (ln === 'r') {
        const rpr = kid(n, 'rPr'), on = t => { const x = kid(rpr, t); return x ? attrAny(x, 'val') !== '0' && attrAny(x, 'val') !== 'false' : null; };
        const rs = styles[attrAny(kid(rpr, 'rStyle'), 'val')] || {};
        const b = on('b') ?? rs.b ?? inherit.b, i = on('i') ?? rs.i ?? inherit.i, u = kid(rpr, 'u') && attrAny(kid(rpr, 'u'), 'val') !== 'none', st = on('strike');
        const caps = on('caps'), va = attrAny(kid(rpr, 'vertAlign'), 'val');
        for (const c of kids(n)) {
          if (c.localName === 't') {
            let s = c.textContent; if (caps) s = s.toUpperCase();
            let el = h(va === 'superscript' ? 'sup' : va === 'subscript' ? 'sub' : 'span', '', s);
            if (b) el.style.fontWeight = '700'; if (i) el.style.fontStyle = 'italic';
            if (u || st) el.style.textDecoration = [u ? 'underline' : '', st ? 'line-through' : ''].join(' ').trim();
            out.appendChild(el); text += s;
          } else if (c.localName === 'tab') { out.appendChild(h('span', 'tab', '\t')); text += '\t'; }
          else if (c.localName === 'br' || c.localName === 'cr') { if (attrAny(c, 'type') === 'page') { out.appendChild(h('hr', 'pg')); } else out.appendChild(h('br')); text += '\n'; }
          else if (c.localName === 'drawing' || c.localName === 'pict') {
            const blip = c.getElementsByTagNameNS('*', 'blip')[0] || c.getElementsByTagNameNS('*', 'imagedata')[0];
            const rid = blip && (attrAny(blip, 'embed') || attrAny(blip, 'id'));
            const url = rid && rels[rid] && await media(rels[rid]);
            if (url) { const img = h('img'); img.src = url; img.alt = ''; const ext = c.getElementsByTagNameNS('*', 'extent')[0]; if (ext) img.style.width = Math.min(100, Number(attrAny(ext, 'cx')) / 9525 / 6.2) + '%'; out.appendChild(img); }
          } else if (c.localName === 'sym') { out.appendChild(h('span', '', '•')); text += '•'; }
        }
      } else if (ln === 'hyperlink' || ln === 'ins' || ln === 'smartTag' || ln === 'fldSimple' || ln === 'customXml') await runs(n, out, inherit);
      else if (ln === 'sdt') await runs(kid(n, 'sdtContent'), out, inherit);
    }
  }
  async function para(p, host) {
    const ppr = kid(p, 'pPr'), sid = attrAny(kid(ppr, 'pStyle'), 'val') || '', st = styles[sid] || { name: sid.toLowerCase() };
    const lvl = (/(heading|titolo|überschrift|titre) ?(\d)/.exec(st.name) || /^(heading|titolo)(\d)$/i.exec(sid) || [])[2];
    const tag = st.name === 'title' || /^(title|titolo)$/i.test(sid) ? 'h1' : lvl ? 'h' + Math.min(6, Number(lvl) + 1) : 'p';
    const el = h(tag);
    const jc = attrAny(kid(ppr, 'jc'), 'val'); if (jc) el.style.textAlign = { both: 'justify', distribute: 'justify', center: 'center', right: 'right', end: 'right' }[jc] || 'left';
    const ind = kid(ppr, 'ind'), left = Number(attrAny(ind, 'left') || attrAny(ind, 'start') || 0); if (left > 0) el.style.paddingLeft = Math.min(40, left / 20 * 0.75) + 'px';
    if (kid(ppr, 'numPr') || st.num) { el.classList.add('dli'); el.appendChild(h('span', 'bul', '•')); }
    await runs(p, el, { b: st.b, i: st.i });
    if (!el.textContent.trim() && !el.querySelector('img')) el.classList.add('empty');
    host.appendChild(el); text += '\n';
  }
  async function block(parent, host) {
    for (const n of kids(parent)) {
      if (n.localName === 'p') await para(n, host);
      else if (n.localName === 'tbl') {
        const wrap = h('div', 'tblw'), t = h('table'); wrap.appendChild(t); host.appendChild(wrap);
        for (const tr of kids(n, 'tr')) {
          const row = h('tr'); t.appendChild(row);
          for (const tc of kids(tr, 'tc')) {
            const td = h('td'), span = attrAny(kid(kid(tc, 'tcPr'), 'gridSpan'), 'val'); if (span) td.colSpan = Number(span);
            row.appendChild(td); await block(tc, td); text += '\t';
          }
          text += '\n';
        }
      } else if (n.localName === 'sdt') await block(kid(n, 'sdtContent'), host);
      else if (n.localName === 'customXml' || n.localName === 'ins') await block(n, host);
    }
  }
  const body = doc.getElementsByTagNameNS('*', 'body')[0];
  await block(body, page);
  return text;
}

// ------------------------------------------------ OpenDocument (.odt/.ods/.odp)
async function odfRender(host, u8, urls) {
  const files = await readZip(u8), f = files.find(x => x.path === 'content.xml');
  const doc = xml(utf8.decode(await f.get()));
  const bold = new Set(), ital = new Set();
  for (const st of doc.getElementsByTagNameNS('*', 'style')) {
    const tp = kid(st, 'text-properties'); if (!tp) continue;
    if (/bold|[6-9]00/.test(attrAny(tp, 'font-weight') || '')) bold.add(attrAny(st, 'name'));
    if (attrAny(tp, 'font-style') === 'italic') ital.add(attrAny(st, 'name'));
  }
  const page = h('div', 'vw-doc'); host.appendChild(page);
  let text = '';
  const media = async href => { const b = await files.find(x => x.path === href)?.get(); if (!b) return null; const type = /\.png$/i.test(href) ? 'image/png' : /\.jpe?g$/i.test(href) ? 'image/jpeg' : /\.gif$/i.test(href) ? 'image/gif' : null; if (!type) return null; const u = URL.createObjectURL(new Blob([b], { type })); urls.push(u); return u; };
  async function inline(n, out) {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { out.appendChild(document.createTextNode(c.nodeValue)); text += c.nodeValue; continue; }
      const ln = c.localName;
      if (ln === 's') { const k = Number(attrAny(c, 'c') || 1); out.appendChild(document.createTextNode(' '.repeat(k))); text += ' '; }
      else if (ln === 'tab') { out.appendChild(h('span', 'tab', '\t')); text += '\t'; }
      else if (ln === 'line-break') { out.appendChild(h('br')); text += '\n'; }
      else if (ln === 'span' || ln === 'a') { const s = h('span'); const sn = attrAny(c, 'style-name'); if (bold.has(sn)) s.style.fontWeight = '700'; if (ital.has(sn)) s.style.fontStyle = 'italic'; await inline(c, s); out.appendChild(s); }
      else if (ln === 'frame') { const im = c.getElementsByTagNameNS('*', 'image')[0]; const u = im && await media(attrAny(im, 'href')); if (u) { const img = h('img'); img.src = u; img.alt = ''; out.appendChild(img); } }
      else if (ln !== 'note' && ln !== 'annotation' && ln !== 'bookmark') await inline(c, out);
    }
  }
  async function block(n, out) {
    for (const c of kids(n)) {
      const ln = c.localName;
      if (ln === 'p' || ln === 'h') { const el = h(ln === 'h' ? 'h' + Math.min(6, Number(attrAny(c, 'outline-level') || 1) + 1) : 'p'); await inline(c, el); if (!el.textContent.trim() && !el.querySelector('img')) el.classList.add('empty'); out.appendChild(el); text += '\n'; }
      else if (ln === 'list') for (const it of kids(c, 'list-item')) { const el = h('div', 'dli'); el.appendChild(h('span', 'bul', '•')); await block(it, el); out.appendChild(el); }
      else if (ln === 'table') {
        const wrap = h('div', 'tblw'), t = h('table'); wrap.appendChild(t); out.appendChild(wrap);
        let rows = 0;
        for (const tr of c.getElementsByTagNameNS('*', 'table-row')) {
          if (rows++ > 500) break;
          const row = h('tr'), rep = Math.min(5, Number(attrAny(tr, 'number-rows-repeated') || 1));
          for (const tc of kids(tr)) { if (tc.localName !== 'table-cell' && tc.localName !== 'covered-table-cell') continue; const n = Math.min(30, Number(attrAny(tc, 'number-columns-repeated') || 1)); for (let k = 0; k < n; k++) { const td = h('td'); await block(tc, td); row.appendChild(td); } text += '\t'; }
          while (row.lastChild && !row.lastChild.textContent.trim()) row.lastChild.remove();
          if (row.children.length) for (let k = 0; k < rep; k++) t.appendChild(k ? row.cloneNode(true) : row);
          text += '\n';
        }
      } else if (ln === 'section' || ln === 'text' || ln === 'spreadsheet' || ln === 'drawing' || ln === 'presentation' || ln === 'body') await block(c, out);
      else if (ln === 'page') { const s = h('div', 'vw-slide'); await block(c, s); out.appendChild(s); }
      else if (ln === 'frame' || ln === 'text-box' || ln === 'custom-shape' || ln === 'g') await block(c, out);
    }
  }
  await block(doc.documentElement, page);
  return text;
}

// ------------------------------------------------ Excel (.xlsx)
async function xlsxRender(host, u8) {
  const files = await readZip(u8), get = async p => { const f = files.find(x => x.path === p); return f ? utf8.decode(await f.get()) : null; };
  const ss = []; const ssx = await get('xl/sharedStrings.xml');
  if (ssx) for (const si of xml(ssx).getElementsByTagNameNS('*', 'si')) ss.push([...si.getElementsByTagNameNS('*', 't')].map(t => t.textContent).join(''));
  const wb = xml(await get('xl/workbook.xml')), rels = {};
  const rr = await get('xl/_rels/workbook.xml.rels'); if (rr) for (const r of xml(rr).getElementsByTagName('Relationship')) rels[r.getAttribute('Id')] = r.getAttribute('Target');
  let text = '';
  const col = ref => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  for (const sh of wb.getElementsByTagNameNS('*', 'sheet')) {
    const target = rels[attrAny(sh, 'id')] || ''; const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    const sx = await get(path); if (!sx) continue;
    host.appendChild(h('div', 'vw-sheet-t', sh.getAttribute('name')));
    const wrap = h('div', 'tblw vw-sheet'), t = h('table'); wrap.appendChild(t); host.appendChild(wrap);
    text += sh.getAttribute('name') + '\n';
    let nr = 0;
    for (const r of xml(sx).getElementsByTagNameNS('*', 'row')) {
      if (nr++ >= 1000) break;
      const vals = [];
      for (const c of kids(r, 'c')) {
        const ty = c.getAttribute('t'), v = kid(c, 'v')?.textContent ?? '';
        let s = ty === 's' ? ss[Number(v)] ?? '' : ty === 'inlineStr' ? [...c.getElementsByTagNameNS('*', 't')].map(x => x.textContent).join('') : ty === 'b' ? (v === '1' ? 'VERO' : 'FALSO') : v;
        if ((!ty || ty === 'n') && v && /^-?\d+(\.\d+)?(E-?\d+)?$/i.test(v)) s = String(Math.round(Number(v) * 100) / 100).replace('.', ',');
        const k = c.getAttribute('r') ? col(c.getAttribute('r')) : vals.length; if (k < 60) vals[k] = s;
      }
      if (!vals.some(x => x)) continue;
      const tr = h('tr'); for (let k = 0; k < vals.length; k++) tr.appendChild(h('td', '', vals[k] ?? '')); t.appendChild(tr);
      text += vals.map(x => x ?? '').join('\t') + '\n';
    }
  }
  return text;
}

// ------------------------------------------------ vecchio Excel (.xls, BIFF8)
export function xlsSheets(u8) {
  const c = cfb(u8), wb = c.get('Workbook') || c.get('Book');
  if (!wb) throw new Error('Foglio Excel non leggibile');
  const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
  const recs = [];
  for (let p = 0; p + 4 <= wb.length;) { const t = dv.getUint16(p, true), l = dv.getUint16(p + 2, true); recs.push({ t, p: p + 4, l, at: p }); p += 4 + l; }
  const str16 = (p, n, high) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(high ? dv.getUint16(p + i * 2, true) : wb[p + i]); return s; };
  if (recs.some(r => r.t === 0x2f)) throw new Error('Foglio Excel protetto da password');
  const sheets = [], sst = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.t === 0x85) { const cch = wb[r.p + 6], fl = wb[r.p + 7]; if (wb[r.p + 5] === 0) sheets.push({ pos: dv.getUint32(r.p, true), name: str16(r.p + 8, cch, fl & 1) }); }
    if (r.t === 0xfc) {
      const segs = [wb.subarray(r.p, r.p + r.l)]; for (let k = i + 1; k < recs.length && recs[k].t === 0x3c; k++) segs.push(wb.subarray(recs[k].p, recs[k].p + recs[k].l));
      let si = 0, off = 8;
      const fix = () => { while (si < segs.length && off >= segs[si].length) { si++; off = 0; } };
      const u8r = () => { fix(); return si < segs.length ? segs[si][off++] : 0; };
      const u16 = () => u8r() | u8r() << 8, u32 = () => (u16() | u16() << 16) >>> 0;
      const skip = n => { while (n > 0) { fix(); if (si >= segs.length) return; const k = Math.min(n, segs[si].length - off); off += k; n -= k; } };
      const total = new DataView(segs[0].buffer, segs[0].byteOffset).getUint32(4, true);
      for (let k = 0; k < total && si < segs.length; k++) {
        let cch = u16(); const fl = u8r(); let high = fl & 1;
        const runs = fl & 8 ? u16() : 0, ext = fl & 4 ? u32() : 0;
        let s = '';
        while (cch > 0) {
          if (si < segs.length && off >= segs[si].length) { si++; off = 0; if (si >= segs.length) break; high = segs[si][off++] & 1; }
          const seg = segs[si], n = Math.min(cch, Math.floor((seg.length - off) / (high ? 2 : 1)));
          for (let j = 0; j < n; j++) s += String.fromCharCode(high ? seg[off + j * 2] | seg[off + j * 2 + 1] << 8 : seg[off + j]);
          off += n * (high ? 2 : 1); cch -= n;
          if (!n && off < seg.length) break;
        }
        skip(runs * 4 + ext); sst.push(s);
      }
    }
  }
  const rk = v => { let x; if (v & 2) x = v >> 2; else { const b = new DataView(new ArrayBuffer(8)); b.setUint32(4, v & 0xfffffffc, true); x = b.getFloat64(0, true); } return v & 1 ? x / 100 : x; };
  const num = x => String(Math.round(x * 100) / 100).replace('.', ',');
  return sheets.map(sh => {
    const rows = []; const set = (r, c, v) => { if (r < 1000 && c < 60) (rows[r] = rows[r] || [])[c] = v; };
    let i = recs.findIndex(r => r.at === sh.pos), lastF = null;
    for (i++; i > 0 && i < recs.length && recs[i].t !== 0x0a; i++) {
      const { t, p } = recs[i], row = dv.getUint16(p, true), col = dv.getUint16(p + 2, true);
      if (t === 0xfd) set(row, col, sst[dv.getUint32(p + 6, true)] ?? '');
      else if (t === 0x203) set(row, col, num(dv.getFloat64(p + 6, true)));
      else if (t === 0x27e) set(row, col, num(rk(dv.getUint32(p + 6, true))));
      else if (t === 0xbd) { const last = dv.getUint16(p + recs[i].l - 2, true); for (let cc = col, q = p + 4; cc <= last; cc++, q += 6) set(row, cc, num(rk(dv.getUint32(q + 2, true)))); }
      else if (t === 0x204) { const n = dv.getUint16(p + 6, true); set(row, col, str16(p + 9, n, wb[p + 8] & 1)); }
      else if (t === 0x06) { if (dv.getUint16(p + 12, true) === 0xffff) { lastF = [row, col]; if (wb[p + 6] === 1) set(row, col, wb[p + 8] ? 'VERO' : 'FALSO'); } else set(row, col, num(dv.getFloat64(p + 6, true))); }
      else if (t === 0x207 && lastF) { const n = dv.getUint16(p, true); set(lastF[0], lastF[1], str16(p + 3, n, wb[p + 2] & 1)); lastF = null; }
    }
    return { name: sh.name, rows: rows.filter(r => r && r.some(x => x)) };
  });
}
function sheetTables(host, sheets) {
  let text = '';
  for (const sh of sheets) {
    host.appendChild(h('div', 'vw-sheet-t', sh.name));
    const wrap = h('div', 'tblw vw-sheet'), t = h('table'); wrap.appendChild(t); host.appendChild(wrap);
    text += sh.name + '\n';
    for (const r of sh.rows) { const tr = h('tr'); for (let k = 0; k < r.length; k++) tr.appendChild(h('td', '', r[k] ?? '')); t.appendChild(tr); text += r.map(x => x ?? '').join('\t') + '\n'; }
  }
  return text;
}

// ------------------------------------------------ PowerPoint (.pptx)
async function pptxRender(host, u8) {
  const files = await readZip(u8);
  const slides = files.filter(f => /^ppt\/slides\/slide\d+\.xml$/.test(f.path)).sort((a, b) => Number(a.path.match(/\d+/)[0]) - Number(b.path.match(/\d+/)[0]));
  let text = '', n = 0;
  for (const s of slides) {
    const card = h('div', 'vw-slide'); card.appendChild(h('div', 'vw-slide-n', 'Diapositiva ' + (++n)));
    for (const p of xml(utf8.decode(await s.get())).getElementsByTagNameNS('*', 'p')) {
      const t = [...p.getElementsByTagNameNS('*', 't')].map(x => x.textContent).join('');
      if (t.trim()) { card.appendChild(h('p', '', t)); text += t + '\n'; }
    }
    host.appendChild(card);
  }
  return text;
}

// ------------------------------------------------ testo semplice in "pagina"
function textPage(host, t, cls = '') {
  const page = h('div', 'vw-doc ' + cls);
  for (const para of t.split(/\n/)) { const p = h('p', '', para); if (!para.trim()) p.className = 'empty'; page.appendChild(p); }
  host.appendChild(page);
}

// ------------------------------------------------ API: mostra il documento, restituisce il testo letto
// opts.ocr(blob) per leggere le anteprime-immagine (Pages recenti)
export async function renderDoc(host, u8, name, mime, opts = {}) {
  const urls = opts.urls || [];
  const kind = await sniff(u8, name, mime);
  if (kind === 'pdf') { const pdfHost = h('div', 'vw-pdf'); host.appendChild(pdfHost); await renderPdf(pdfHost, u8); return { kind, text: null }; }
  if (kind === 'image') {
    const url = URL.createObjectURL(new Blob([u8], { type: mime && /^image\//.test(mime) ? mime : 'image/jpeg' })); urls.push(url);
    const wrap = h('div', 'vw-paper'), img = h('img'); img.alt = ''; img.src = url; wrap.appendChild(img); host.appendChild(wrap);
    await new Promise(r => { img.onload = r; img.onerror = () => { wrap.replaceWith(h('div', 'vw-load', 'Questa foto (HEIC) non si può mostrare su questo browser: su iPhone si apre normalmente.')); r(); }; });
    return { kind, text: null };
  }
  if (kind === 'p7m') {
    const { content, signers } = unwrapP7m(u8);
    const inner = name.replace(/\.p7m$/i, '') || 'documento';
    const sig = h('div', 'vw-sig');
    sig.appendChild(h('b', '', '✓ Documento firmato digitalmente'));
    sig.appendChild(h('small', '', signers.length ? 'Firmato da ' + signers.map(s => s.cn + (s.org ? ` (${s.org})` : '')).join(', ') : 'Firmatario non indicato nel file'));
    host.appendChild(sig);
    const r = await renderDoc(host, content, inner, '', { ...opts, urls });
    return { ...r, kind: 'p7m:' + r.kind, inner: { bytes: content, name: inner }, signers };
  }
  if (kind === 'docx') return { kind, text: await docxRender(host, u8, urls) };
  if (kind === 'odt' || kind === 'ods' || kind === 'odp') return { kind, text: await odfRender(host, u8, urls) };
  if (kind === 'xlsx') return { kind, text: await xlsxRender(host, u8) };
  if (kind === 'pptx') return { kind, text: await pptxRender(host, u8) };
  if (kind === 'doc') { const t = docText(u8); textPage(host, t); return { kind, text: t }; }
  if (kind === 'xls') return { kind, text: sheetTables(host, xlsSheets(u8)) };
  if (kind === 'rtf') { const t = rtfText(u8); textPage(host, t); return { kind, text: t }; }
  if (kind === 'eml') {
    const m = emlParse(u8), card = h('div', 'vw-doc vw-mail');
    for (const [k, v] of [['Da', m.from], ['A', m.to], ['Oggetto', m.subject], ['Data', m.date]]) if (v) { const p = h('p', 'hdr'); p.appendChild(h('b', '', k + ': ')); p.appendChild(document.createTextNode(v)); card.appendChild(p); }
    if (m.atts.length) card.appendChild(h('p', 'hdr', '📎 ' + m.atts.join(', ')));
    card.appendChild(h('hr')); for (const l of m.text.split('\n')) card.appendChild(h('p', l.trim() ? '' : 'empty', l));
    host.appendChild(card);
    return { kind, text: [m.subject, m.from, m.to, m.text].join('\n') };
  }
  if (kind === 'iwork') {
    const files = await readZip(u8), pdf = files.find(f => f.path === 'QuickLook/Preview.pdf');
    if (pdf) { await renderDoc(host, await pdf.get(), 'Preview.pdf', 'application/pdf', opts); return { kind, text: null }; }
    const jpg = files.find(f => f.path === 'preview.jpg') || files.find(f => f.path === 'QuickLook/Thumbnail.jpg') || files.find(f => /^preview.*\.jpg$/.test(f.path));
    if (jpg) {
      const b = await jpg.get(); host.appendChild(h('div', 'vw-load small', 'Anteprima della prima pagina salvata da Pages/Numbers/Keynote.'));
      await renderDoc(host, b, 'preview.jpg', 'image/jpeg', opts);
      return { kind, text: null };
    }
    return { kind: '', text: null };
  }
  if (kind === 'text') { const t = utf8.decode(u8.subarray(0, 400000)); host.appendChild(h('pre', 'vw-paper vw-pre', t)); return { kind, text: t }; }
  return { kind: '', text: null };
}

// elenco dei file contenuti in un pacchetto Pages/Numbers/Keynote
export async function iworkPreview(u8) {
  const files = await readZip(u8);
  const pdf = files.find(f => f.path === 'QuickLook/Preview.pdf'); if (pdf) return { pdf: await pdf.get() };
  const jpg = files.find(f => f.path === 'preview.jpg') || files.find(f => f.path === 'QuickLook/Thumbnail.jpg');
  return jpg ? { jpg: await jpg.get() } : {};
}
export { emlParse };
