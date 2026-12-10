// Stile mappa "lavanda / neon" su tile vettoriali OpenFreeMap (schema OpenMapTiles, nessuna API key)
const C = {
  land: '#bac1e6',
  residential: '#b3bbe2',
  building: '#a4acd9',
  buildingLine: '#97a0d2',
  park: '#8fcf83',
  wood: '#86c67b',
  sand: '#e9dca0',
  water: '#4f95e2',
  waterDeep: '#3f86d6',
  road: '#f7f8fd',
  roadCase: '#9aa3d3',
  major: '#ffffff',
  highway: '#f6ecb9',
  highwayCase: '#d6c27e',
  rail: '#8e96c6',
  label: '#20234a',
  halo: '#ffffff',
};


// categorie dei punti di interesse (subclass OpenMapTiles) -> icona
export const POI_CATS = {
  spesa: ['supermarket', 'convenience', 'greengrocer', 'butcher', 'deli', 'grocery', 'cheese', 'seafood', 'frozen_food', 'beverages', 'organic'],
  farmacia: ['pharmacy', 'chemist', 'doctors', 'clinic', 'hospital', 'dentist'],
  tabacchi: ['tobacco', 'newsagent', 'kiosk', 'e-cigarette'],
  posta: ['post_office', 'parcel_locker'],
  vestiti: ['laundry', 'dry_cleaning'],
  cibo: ['bakery', 'pastry', 'restaurant', 'fast_food', 'cafe', 'bar', 'ice_cream', 'pub'],
  bimba: ['kindergarten', 'childcare', 'baby_goods', 'toys'],
};
const POI_NOISE = ['parking', 'bus_stop', 'gate', 'drinking_water', 'waste_basket', 'bicycle_parking', 'lift_gate', 'recycling', 'telephone',
  'toilets', 'bench', 'atm', 'bollard', 'swimming_pool', 'garden', 'playground', 'pitch', 'park', 'tram_stop', 'parking_entrance', 'shelter', 'vending_machine', 'motorcycle_parking', 'charging_station'];
const allCat = Object.values(POI_CATS).flat();
const iconExpr = ['match', ['get', 'subclass'], ...Object.entries(POI_CATS).flatMap(([k, v]) => [v, 'poi-' + k]), 'poi-pin'];
const poiText = {
  'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name']], 'text-font': ['Noto Sans Bold'], 'text-size': 11,
  'text-anchor': 'top', 'text-offset': [0, 1.1], 'text-max-width': 8, 'text-optional': true,
};
const hiddenOpacity = ['case', ['boolean', ['feature-state', 'hidden'], false], 0, 1];
const poiPaint = { 'text-color': '#2a2d55', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6, 'icon-opacity': hiddenOpacity, 'text-opacity': hiddenOpacity };

export function buildStyle() {
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
      myplaces: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': C.land } },
      { id: 'residential', type: 'fill', source: 'omt', 'source-layer': 'landuse',
        filter: ['in', ['get', 'class'], ['literal', ['residential', 'suburb', 'neighbourhood', 'commercial', 'retail']]],
        paint: { 'fill-color': C.residential } },
      { id: 'sand', type: 'fill', source: 'omt', 'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['sand']]], paint: { 'fill-color': C.sand } },
      { id: 'religious', type: 'fill', source: 'omt', 'source-layer': 'landuse',
        filter: ['in', ['get', 'class'], ['literal', ['religious', 'cemetery']]], paint: { 'fill-color': '#e7d79a', 'fill-opacity': 0.7 } },
      { id: 'grass', type: 'fill', source: 'omt', 'source-layer': 'landcover',
        filter: ['in', ['get', 'class'], ['literal', ['grass', 'farmland', 'wetland']]], paint: { 'fill-color': C.park, 'fill-opacity': 0.9 } },
      { id: 'wood', type: 'fill', source: 'omt', 'source-layer': 'landcover',
        filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': C.wood } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': C.park } },
      { id: 'pitch', type: 'fill', source: 'omt', 'source-layer': 'landuse',
        filter: ['in', ['get', 'class'], ['literal', ['pitch', 'stadium', 'playground']]], paint: { 'fill-color': '#9ad88d' } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': C.water } },
      { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway',
        paint: { 'line-color': C.water, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 16, 4] } },
      { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 13,
        paint: { 'fill-color': C.building, 'fill-outline-color': C.buildingLine,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, 1] } },

      // strade: bordi
      { id: 'road-minor-case', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service']]], minzoom: 13,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.roadCase, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 13, 1.5, 17, 10, 20, 36] } },
      { id: 'road-major-case', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.roadCase, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 10, 1.2, 14, 5, 17, 18, 20, 50] } },
      { id: 'road-hw-case', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.highwayCase, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 8, 1.5, 14, 7, 17, 22, 20, 60] } },
      // strade: riempimento
      { id: 'path', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 15,
        filter: ['in', ['get', 'class'], ['literal', ['path', 'track']]],
        paint: { 'line-color': '#e9ebf8', 'line-width': 1.2, 'line-dasharray': [2, 1.5] } },
      { id: 'road-minor', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['minor', 'service']]], minzoom: 12,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.road, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 12, 0.6, 17, 8, 20, 32] } },
      { id: 'road-major', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.major, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 10, 0.8, 14, 3.5, 17, 15, 20, 45] } },
      { id: 'road-hw', type: 'line', source: 'omt', 'source-layer': 'transportation',
        filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': C.highway, 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 8, 1, 14, 5, 17, 18, 20, 54] } },
      { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12,
        filter: ['==', ['get', 'class'], 'rail'],
        paint: { 'line-color': C.rail, 'line-width': 1.5, 'line-dasharray': [3, 2] } },

      // etichette
      { id: 'water-name', type: 'symbol', source: 'omt', 'source-layer': 'waterway', minzoom: 13,
        filter: ['has', 'name'],
        layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name']], 'text-font': ['Noto Sans Italic'], 'text-size': 13, 'text-letter-spacing': 0.1 },
        paint: { 'text-color': '#2a3b7a', 'text-halo-color': 'rgba(255,255,255,.7)', 'text-halo-width': 1 } },
      { id: 'street-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 13.5,
        filter: ['any', ['>=', ['zoom'], 15], ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary', 'trunk']]]],
        layout: { 'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name']], 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 14, 10, 16, 12, 18, 14] },
        paint: { 'text-color': '#3f4478', 'text-halo-color': C.halo, 'text-halo-width': 1.6 } },
      { id: 'housenumber', type: 'symbol', source: 'omt', 'source-layer': 'housenumber', minzoom: 17.5,
        layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Noto Sans Regular'], 'text-size': 10 },
        paint: { 'text-color': '#6e74a8', 'text-halo-color': 'rgba(255,255,255,.6)', 'text-halo-width': 1 } },
      { id: 'poi-other', type: 'symbol', source: 'omt', 'source-layer': 'poi', minzoom: 17,
        filter: ['all', ['has', 'name'], ['!', ['in', ['get', 'subclass'], ['literal', [...allCat, ...POI_NOISE]]]]],
        layout: { 'icon-image': 'poi-pin', 'icon-size': 0.8, 'icon-allow-overlap': false, ...poiText, 'text-size': 10 },
        paint: { ...poiPaint, 'text-color': '#4f5585' } },
      { id: 'poi-main', type: 'symbol', source: 'omt', 'source-layer': 'poi', minzoom: 15,
        filter: ['all', ['has', 'name'], ['in', ['get', 'subclass'], ['literal', allCat]]],
        layout: { 'icon-image': iconExpr, 'symbol-sort-key': ['get', 'rank'], ...poiText },
        paint: poiPaint },
      // luoghi salvati da voi: stesso aspetto dei punti della mappa, sempre visibili
      { id: 'myplaces', type: 'symbol', source: 'myplaces', minzoom: 11,
        layout: { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'symbol-sort-key': 0, ...poiText, 'text-optional': true },
        paint: { 'text-color': '#2a2d55', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 } },
      { id: 'place-small', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 11,
        filter: ['in', ['get', 'class'], ['literal', ['suburb', 'quarter', 'neighbourhood', 'village', 'hamlet']]],
        layout: { 'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name']], 'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 16, 14], 'text-max-width': 7, 'text-line-height': 1 },
        paint: { 'text-color': C.label, 'text-halo-color': C.halo, 'text-halo-width': 2 } },
      { id: 'place-city', type: 'symbol', source: 'omt', 'source-layer': 'place',
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town']]],
        layout: { 'text-field': ['coalesce', ['get', 'name:it'], ['get', 'name']], 'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 6, 13, 12, 22] },
        paint: { 'text-color': '#ffffff', 'text-halo-color': C.label, 'text-halo-width': 2.2 } },
    ],
  };
}
