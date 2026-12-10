// Utility condivise
export const $ = (s, r = document) => r.querySelector(s);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = n => (n < 0 ? '-' : '') + '$' + Math.abs(Math.round(n || 0)).toLocaleString('it-IT');
export const pad = n => String(n).padStart(2, '0');

export function haversine(a, b) {
  if (!a || !b) return null;
  const R = 6371000, toR = x => x * Math.PI / 180;
  const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export const fmtDist = m => m == null ? '' : m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} km`;

export const fmtTime = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const dayKey = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const startOfDay = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
export const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

export function fmtDay(ts) {
  const d0 = startOfDay(Date.now()), d = startOfDay(ts);
  const diff = Math.round((d - d0) / 86400000);
  if (diff === 0) return 'oggi';
  if (diff === -1) return 'ieri';
  if (diff === 1) return 'domani';
  const dt = new Date(ts);
  return `${GIORNI[dt.getDay()]} ${dt.getDate()} ${MESI[dt.getMonth()]}`;
}
export const fmtWhen = ts => `${fmtDay(ts)} ${fmtTime(ts)}`;

export function dur(ms) {
  ms = Math.abs(ms);
  const m = Math.round(ms / 60000);
  if (m < 1) return 'meno di 1 min';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 24) return r ? `${h} h ${r} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} g ${h % 24} h`;
}
export const ago = ts => (Date.now() - ts < 60000 ? 'adesso' : `${dur(Date.now() - ts)} fa`);
export const until = ts => `tra ${dur(ts - Date.now())}`;

export const toLocalInput = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fromLocalInput = s => (s ? new Date(s).getTime() : null);

export function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
export function setPath(obj, path, val) {
  const ks = path.split('.');
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) { if (o[ks[i]] == null) o[ks[i]] = {}; o = o[ks[i]]; }
  o[ks[ks.length - 1]] = val;
}
export const rid = () => Math.random().toString(36).slice(2, 10);
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const NAV_APPS = {
  apple: { label: 'Mappe (Apple)', url: p => `https://maps.apple.com/?daddr=${p.lat},${p.lng}&dirflg=d` },
  google: { label: 'Google Maps', url: p => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving` },
  waze: { label: 'Waze', url: p => `https://waze.com/ul?ll=${p.lat},${p.lng}&navigate=yes` },
};
export const navUrl = (p, app) => (NAV_APPS[app] || (isIOS() ? NAV_APPS.apple : NAV_APPS.google)).url(p);
export function urlB64ToUint8Array(b64) {
  const padding = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}
