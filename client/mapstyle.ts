import type { StyleSpecification, ExpressionSpecification, LayerSpecification } from 'maplibre-gl';

export type Theme = 'night' | 'day';
type Pal = Record<'bg' | 'urban' | 'industrial' | 'park' | 'grass' | 'pitch' | 'school' | 'hospital' | 'cemetery' | 'plaza' | 'water' | 'building' | 'building3d' | 'buildingLine' | 'road' | 'roadCase' | 'main' | 'mainCase' | 'path' | 'rail' | 'text' | 'textMinor' | 'halo' | 'number' | 'poi' | 'route' | 'routeCase' | 'done', string>;

export const PALETTES: Record<Theme, Pal> = {
  day: { bg: '#f5f3ee', urban: '#f1f0ed', industrial: '#ebe9ec', park: '#c3ecb2', grass: '#d9efca', pitch: '#a9dfa0', school: '#eae6df', hospital: '#fbe3e3', cemetery: '#d2e3c8', plaza: '#f0ebe4', water: '#90daee',
    building: '#e5e3df', building3d: '#dcd9d4', buildingLine: '#d3d0ca', road: '#ffffff', roadCase: '#dcdde1', main: '#a8bdd3', mainCase: '#8fa6be', path: '#d9d4c7', rail: '#c2c0bd', text: '#3f4a57', textMinor: '#6d7580', halo: '#ffffff', number: '#8d8a84', poi: '#5a6570', route: '#1a6bff', routeCase: '#0b45b8', done: '#9aa7b8' },
  night: { bg: '#1d2430', urban: '#212936', industrial: '#252b38', park: '#1f3a34', grass: '#20332f', pitch: '#25463c', school: '#2a2f39', hospital: '#38292f', cemetery: '#22362f', plaza: '#272e3a', water: '#0f2a3d',
    building: '#2a3341', building3d: '#313b4b', buildingLine: '#364152', road: '#3b4657', roadCase: '#171d27', main: '#5f728c', mainCase: '#222a37', path: '#343d4b', rail: '#4a5360', text: '#d5dbe4', textMinor: '#a3aebc', halo: '#171d27', number: '#7f8b9b', poi: '#a9b4c2', route: '#4d8dff', routeCase: '#173e8f', done: '#59667a' },
};

const FONT = ['Google Sans Flex Variable'];
const width = (stops: [number, number][], extra = 0): ExpressionSpecification => ['interpolate', ['exponential', 1.55], ['zoom'], ...stops.flatMap(([z, w]) => [z, w + extra])] as unknown as ExpressionSpecification;
const LOCAL: [number, number][] = [[12, 0.6], [14, 2], [16, 8], [18, 24], [20, 80]];
const MAIN: [number, number][] = [[11, 1.4], [13, 3], [15, 8], [16, 13], [18, 34], [20, 110]];

export function buildStyle(theme: Theme, data: Record<string, GeoJSON.FeatureCollection>): StyleSpecification {
  const c = PALETTES[theme], empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
  const src = (k: string, o = {}) => ({ type: 'geojson' as const, data: data[k] ?? empty, tolerance: 0.2, ...o });
  const road = (id: string, filter: unknown[], stops: [number, number][], color: string, casing: string, minzoom = 10): LayerSpecification[] => [
    { id: `${id}-case`, type: 'line', source: 'road', minzoom, filter: filter as never, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': casing, 'line-width': width(stops, 1.6) } },
    { id, type: 'line', source: 'road', minzoom, filter: filter as never, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': width(stops) } },
  ];
  const service = road('service', ['==', ['get', 'k'], 1], [[14, 0.5], [16, 4], [18, 11], [20, 40]], c.road, c.roadCase, 14);
  const minor = road('minor', ['in', ['get', 'k'], ['literal', [2, 3]]], LOCAL, c.road, c.roadCase, 11);
  const main = road('main', ['>=', ['get', 'k'], 4], MAIN, c.main, c.mainCase);
  const label = (id: string, filter: unknown[], minzoom: number, size: number): LayerSpecification => ({
    id, type: 'symbol', source: 'road', minzoom, filter: ['all', ['has', 'n'], filter] as never,
    layout: { 'symbol-placement': 'line', 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], minzoom, size - 1, 18, size + 3], 'symbol-spacing': 320, 'text-max-angle': 32, 'text-padding': 6 },
    paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.6 },
  });
  return {
    version: 8,
    sources: {
      land: src('land'), water: src('water'), canal: src('canal'), building: src('building'), road: src('road'), rail: src('rail'), poi: src('poi'), place: src('place'), number: src('number'),
      route: src('route'), done: src('done'), dots: src('dots'),
    },
    sky: { 'sky-color': theme === 'night' ? '#0d1420' : '#a9cdf2', 'horizon-color': theme === 'night' ? '#1d2736' : '#e6f0f8', 'fog-color': c.bg, 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.85 },
    light: { anchor: 'viewport', color: '#ffffff', intensity: theme === 'night' ? 0.25 : 0.2 },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': c.bg } },
      { id: 'land', type: 'fill', source: 'land', paint: { 'fill-antialias': false, 'fill-color': ['match', ['get', 'k'], 'urban', c.urban, 'industrial', c.industrial, 'park', c.park, 'grass', c.grass, 'pitch', c.pitch, 'school', c.school, 'hospital', c.hospital, 'cemetery', c.cemetery, c.plaza] } },
      { id: 'canal', type: 'line', source: 'canal', minzoom: 12, paint: { 'line-color': c.water, 'line-width': width([[12, 0.8], [16, 4], [20, 30]]) } },
      { id: 'water', type: 'fill', source: 'water', paint: { 'fill-color': c.water } },
      { id: 'path', type: 'line', source: 'road', minzoom: 15.5, filter: ['==', ['get', 'k'], 0], paint: { 'line-color': c.path, 'line-width': width([[15, 0.8], [18, 3], [20, 9]]), 'line-dasharray': [2, 1.2] } },
      { id: 'rail', type: 'line', source: 'rail', paint: { 'line-color': c.rail, 'line-width': width([[12, 1], [16, 3], [20, 14]]) } },
      service[0]!, minor[0]!, main[0]!, service[1]!, minor[1]!, main[1]!,
      { id: 'building', type: 'fill', source: 'building', minzoom: 14, maxzoom: 16.2, paint: { 'fill-color': c.building, 'fill-outline-color': c.buildingLine } },
      { id: 'done', type: 'line', source: 'done', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.done, 'line-width': width([[11, 4], [14, 6], [16, 10], [18, 20], [20, 60]]) } },
      { id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.routeCase, 'line-width': width([[11, 5], [14, 7], [16, 11], [18, 22], [20, 64]], 3), 'line-opacity': ['case', ['==', ['get', 'alt'], 1], 0.45, 1] } },
      { id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.route, 'line-width': width([[11, 5], [14, 7], [16, 11], [18, 22], [20, 64]]), 'line-opacity': ['case', ['==', ['get', 'alt'], 1], 0.45, 1] } },
      label('road-name-minor', ['<=', ['get', 'k'], 3], 14.5, 12),
      label('road-name-main', ['>=', ['get', 'k'], 4], 12.5, 12),
      { id: 'building3d', type: 'fill-extrusion', source: 'building', minzoom: 16.2, paint: { 'fill-extrusion-color': c.building3d, 'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 16.2, 0, 16.9, ['get', 'h']], 'fill-extrusion-opacity': 0.72, 'fill-extrusion-vertical-gradient': true } },
      { id: 'number', type: 'symbol', source: 'number', minzoom: 17.3, layout: { 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': 11, 'text-padding': 4 }, paint: { 'text-color': c.number, 'text-halo-color': c.halo, 'text-halo-width': 1 } },
      { id: 'poi', type: 'symbol', source: 'poi', minzoom: 14.5, filter: ['step', ['zoom'], ['==', ['get', 'r'], 1], 15.5, ['<=', ['get', 'r'], 2], 16.5, true] as never,
        layout: { 'icon-image': ['concat', 'poi-', ['get', 'k']], 'icon-size': 1, 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': 11.5, 'text-anchor': 'top', 'text-offset': [0, 0.75], 'text-max-width': 8, 'text-optional': true, 'symbol-sort-key': ['get', 'r'] },
        paint: { 'text-color': c.poi, 'text-halo-color': c.halo, 'text-halo-width': 1.4 } },
      { id: 'place', type: 'symbol', source: 'place', maxzoom: 15.5, layout: { 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': ['match', ['get', 'k'], 'town', 22, 14], 'text-padding': 12 }, paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 2 } },
    ],
  };
}

export const POI_COLORS: Record<string, string> = { food: '#f28b30', shop: '#3f7ee8', fuel: '#5c6bc0', hospital: '#e0504a', hotel: '#d9588f', sight: '#17a398', transit: '#4a80c9', park: '#3a9a55', school: '#8a7f6d', cemetery: '#7d8a75' };
