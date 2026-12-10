// Ricerca luoghi: Photon (indirizzi), Overpass (negozi vicini), reverse geocoding
export const CATS = {
  supermercato: { label: 'Supermercato', icon: 'spesa', q: '["shop"~"^(supermarket|convenience|greengrocer)$"]' },
  farmacia: { label: 'Farmacia', icon: 'farmacia', q: '["amenity"="pharmacy"]' },
  tabacchi: { label: 'Tabacchi', icon: 'tabacchi', q: '["shop"~"^(tobacco|newsagent)$"]' },
  posta: { label: 'Posta', icon: 'posta', q: '["amenity"="post_office"]' },
  lavanderia: { label: 'Lavanderia', icon: 'vestiti', q: '["shop"~"^(laundry|dry_cleaning)$"]' },
  panificio: { label: 'Forno', icon: 'cibo', q: '["shop"~"^(bakery|pastry)$"]' },
};

function photonLabel(p) {
  const street = [p.street, p.housenumber].filter(Boolean).join(' ');
  const main = p.name || street || p.city || '';
  const sub = [p.name && street ? street : '', p.district || p.locality || '', p.city || p.county || ''].filter(Boolean).join(', ');
  return { main, sub };
}

export async function searchAddress(q, near) {
  const u = new URL('https://photon.komoot.io/api/');
  u.searchParams.set('q', q);
  u.searchParams.set('limit', '7');
  if (near) { u.searchParams.set('lat', near.lat); u.searchParams.set('lon', near.lng); }
  const r = await fetch(u);
  const j = await r.json();
  return (j.features || []).map(f => {
    const { main, sub } = photonLabel(f.properties || {});
    return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], label: main, sub, icon: 'pin' };
  });
}

export async function nearby(cat, center) {
  const c = CATS[cat];
  const q = `[out:json][timeout:20];nwr${c.q}(around:3000,${center.lat},${center.lng});out center 40;`;
  const r = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST', body: 'data=' + encodeURIComponent(q),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  const j = await r.json();
  const d2 = (a, b) => (a.lat - b.lat) ** 2 + ((a.lng - b.lng) * Math.cos(a.lat * Math.PI / 180)) ** 2;
  return (j.elements || []).map(e => {
    const t = e.tags || {};
    const lat = e.lat ?? e.center?.lat, lng = e.lon ?? e.center?.lon;
    const addr = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ');
    return { lat, lng, label: t.name || c.label, sub: addr || c.label, icon: c.icon };
  }).filter(x => x.lat != null).sort((a, b) => d2(a, center) - d2(b, center)).slice(0, 15);
}

export async function reverse(p) {
  try {
    const r = await fetch(`https://photon.komoot.io/reverse?lat=${p.lat}&lon=${p.lng}`);
    const j = await r.json();
    const f = (j.features || [])[0];
    if (!f) throw 0;
    const { main, sub } = photonLabel(f.properties || {});
    return main + (sub && !sub.startsWith(main) ? `, ${sub.split(', ')[0]}` : '');
  } catch {
    return `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
  }
}
