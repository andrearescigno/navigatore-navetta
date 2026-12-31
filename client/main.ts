import { AttributionControl, Map as MapGL, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import places from '../data/places.json';
import tripsFile from '../data/trips.json';
import { angleDiff, bearingAt, cumulative, dist, pointAt, type LonLat } from './geo';
import { Awake, Gps, Preview, Voice, type GpsError } from './gps';
import { describe, formatDist, formatTime, phrase, spokenDist, type Route, type Step } from './guidance';
import { buildStyle, POI_COLORS, type Theme } from './mapstyle';
import { RoadNet, type RoadsFile } from './roads';
import { Announcer, Tracker, type Fix, type Progress } from './tracker';
import { bestOrder, buildTrips, normalize, type Place, type PlacesFile, type Stop, type Trip, type TripsFile } from './trips';
import { h, icon, puck, store, toast, turnIcon } from './ui';

setWorkerUrl(workerUrl);
const $ = (id: string) => document.getElementById(id)!;
const sheet = $('sheet'), banner = $('banner'), fabs = $('fabs'), speedBox = $('speed');
type Fc = GeoJSON.FeatureCollection;
type View = 'home' | 'trip' | 'nav' | 'stop' | 'place';

// ---------------------------------------------------------------- stato
const { festa, trips } = buildTrips(tripsFile as TripsFile, places as PlacesFile);
const moved = store.get<Record<string, { point: LonLat; road?: string }>>('positions', {});
const allPlaces = [festa, ...new Map(trips.flatMap((t) => t.stops.map((s) => [s.place.id, s.place] as const))).values()];
const applyMoved = (p: Place) => { const m = moved[p.id]; if (m) { p.point = m.point; p.road = m.road; p.uncertain = undefined; } };
for (const t of trips) for (const s of t.stops) applyMoved(s.place);
applyMoved(festa);
const FRESH = 18 * 3600e3;
const done = Object.fromEntries(Object.entries(store.get<Record<string, number>>('done', {})).filter(([, t]) => Date.now() - t < FRESH));

let view: View = 'home', dir: Trip['dir'] = trips.some((t) => t.dir === 'andata' && !done[t.id]) ? 'andata' : 'ritorno';
let net: RoadNet, map: MapGL, layers: Record<string, Fc>, addresses: Record<string, (string | number)[]>;
let trip: Trip | null = null, plan: { stops: Stop[]; legs: Route[] } | null = null;
const autoTheme = (): Theme => { const x = new Date().getHours(); return x >= 17 || x < 7 ? 'night' : 'day'; };
let theme: Theme = store.get<Theme | null>('theme', null) ?? autoTheme();
const voice = new Voice(store.get('voice', true)), awake = new Awake();
let markers: Marker[] = [], dot: Marker | null = null;

const targets = (t: Trip, stops: Stop[]) => [...stops.map((s) => s.place), festa];
const people = (n: number) => (n === 1 ? '1 persona' : `${n} persone`);
const tripName = (t: Trip) => `${t.dir === 'andata' ? 'Andata' : 'Ritorno'}, giro ${t.n}`;
const verb = (t: Trip) => (t.dir === 'andata' ? 'Fai salire' : 'Fai scendere');
const line = (coords: LonLat[]): Fc => ({ type: 'FeatureCollection', features: coords.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }] : [] });
const snapPlace = (p: Place) => net.snap(p.point, { road: p.road });
function routeBetween(a: Place, b: Place): Route | null {
  const s = snapPlace(a), t = snapPlace(b), p = s && t && net.route(s, t);
  return p ? describe(net, p, b.point) : null;
}
const plans = new Map<string, { stops: Stop[]; legs: Route[] }>();
function makePlan(t: Trip) {
  const known = plans.get(t.id);
  if (known) return { stops: [...known.stops], legs: known.legs };
  const start = festa, { stops } = bestOrder(net, start, t.stops, festa), seq = [start, ...targets(t, stops)];
  const made = { stops, legs: seq.slice(1).map((p, i) => routeBetween(seq[i]!, p)!) };
  plans.set(t.id, made);
  return { ...made, stops: [...stops] };
}

// ---------------------------------------------------------------- mappa
function setData(id: string, fc: Fc) { layers[id] = fc; (map.getSource(id) as GeoJSONSource | undefined)?.setData(fc); }
function poiImages() {
  for (const [k, color] of Object.entries(POI_COLORS)) {
    const c = document.createElement('canvas'); c.width = c.height = 32; const g = c.getContext('2d')!;
    g.beginPath(); g.arc(16, 16, 11, 0, 7); g.fillStyle = color; g.fill(); g.lineWidth = 3.5; g.strokeStyle = theme === 'night' ? '#171d27' : '#fff'; g.stroke();
    if (map.hasImage(`poi-${k}`)) map.removeImage(`poi-${k}`);
    map.addImage(`poi-${k}`, g.getImageData(0, 0, 32, 32), { pixelRatio: 2 });
  }
}
function setTheme(t: Theme) {
  theme = t; document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]')!.setAttribute('content', t === 'night' ? '#1d2430' : '#f5f3ee');
  if (map) { map.setStyle(buildStyle(theme, layers), { diff: false }); map.once('styledata', poiImages); }
}
const side = () => matchMedia('(min-width: 700px), (orientation: landscape)').matches;
function fit(points: LonLat[]) {
  if (!points.length) return;
  const x = points.map((p) => p[0]), y = points.map((p) => p[1]), low = sheet.offsetHeight;
  map.fitBounds([[Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)]],
    { padding: side() ? { top: 60, bottom: 50, left: 450, right: 70 } : { top: 104, bottom: low + 40, left: 46, right: 66 }, pitch: 0, bearing: 0, maxZoom: 16.5, duration: 600 });
}
function showMarkers(stops: Stop[], current = 0) {
  markers.forEach((m) => m.remove());
  const pin = (p: Place, text: string, cls: string) => new Marker({ element: h('div', { class: `stop ${cls}` }, h('span', {}, text)), anchor: 'bottom' }).setLngLat(p.point).addTo(map);
  markers = [pin(festa, 'Festa', 'festa'), ...stops.map((s, i) => pin(s.place, stops.length > 1 ? String(i + 1) : s.place.label, i < current ? 'past' : ''))];
}
function showPlan() {
  if (!trip || !plan) return;
  setData('done', line([])); setData('route', line(plan.legs.flatMap((l) => l.coords))); showMarkers(plan.stops);
  fit([festa.point, ...plan.legs.flatMap((l) => l.coords)]);
}

// ---------------------------------------------------------------- schermate
function render(v: View, ...kids: (Node | null)[]) {
  view = v; document.body.dataset.view = v;
  if (v !== 'nav') { banner.replaceChildren(); speedBox.replaceChildren(); }
  sheet.replaceChildren(...kids.filter((k): k is Node => !!k));
  buttons();
}
new ResizeObserver(() => document.documentElement.style.setProperty('--sheet', `${side() ? 0 : sheet.offsetHeight}px`)).observe(sheet);

function buttons() {
  const list: Node[] = [];
  const add = (label: string, k: Parameters<typeof icon>[0], fn: () => void, text?: string) => list.push(h('button', { type: 'button', 'aria-label': label, class: text ? 'wide' : undefined, onclick: fn }, icon(k), text));
  if (view === 'nav') {
    add('Mostra tutto il percorso', 'route', overview);
    add(voice.on ? 'Spegni la voce' : 'Accendi la voce', voice.on ? 'sound' : 'mute', () => { voice.on = !voice.on; store.set('voice', voice.on); if (!voice.on) voice.stop(); toast(voice.on ? 'Voce accesa' : 'Voce spenta'); buttons(); });
    if (nav && !nav.follow) add('Torna alla guida', 'nav', () => { nav!.follow = true; buttons(); }, 'Centra');
  } else {
    add(theme === 'night' ? 'Passa alla mappa chiara' : 'Passa alla mappa scura', theme === 'night' ? 'sun' : 'moon', () => { setTheme(theme === 'night' ? 'day' : 'night'); store.set('theme', theme); buttons(); });
    if (view !== 'stop') add('Mostra dove sono', 'here', locate);
  }
  fabs.replaceChildren(...list);
}

function home() {
  trip = null; plan = null;
  setData('route', line([])); setData('done', line([]));
  const saved = store.get<{ id: string; order: string[]; index: number; time: number } | null>('active', null);
  const resume = saved && Date.now() - saved.time < 4 * 3600e3 ? trips.find((t) => t.id === saved.id) : undefined;
  const rows = trips.filter((t) => t.dir === dir).map((t) => {
    const p = makePlan(t), km = p.legs.reduce((s, l) => s + l.dist, 0), time = p.legs.reduce((s, l) => s + l.time, 0);
    return h('li', { class: done[t.id] ? 'done' : '' }, h('button', { type: 'button', onclick: () => openTrip(t) },
      h('span', { class: 'num' }, done[t.id] ? icon('check') : String(t.n)), h('b', {}, p.stops.map((s) => s.place.label).join(', ')), h('span', { class: 'time' }, formatTime(time)),
      h('span', { class: 'sub' }, `Giro ${t.n}, ${people(t.stops.reduce((s, x) => s + x.riders.length, 0))}${done[t.id] ? ', fatto' : ''}`), h('span', { class: 'sub km' }, formatDist(km))));
  });
  const tab = (d: Trip['dir'], text: string) => h('button', { type: 'button', 'aria-pressed': dir === d, onclick: () => { dir = d; home(); } }, text);
  render('home', h('div', { class: 'scroll' },
    festa.uncertain ? h('button', { type: 'button', class: 'notice', onclick: () => editPlace(festa, home) }, h('b', {}, 'Conferma dov’è la festa'), festa.uncertain) : null,
    resume ? h('button', { type: 'button', class: 'btn main resume', onclick: () => { const o = saved!.order; trip = resume; plan = makePlan(resume); plan.stops.sort((a, b) => o.indexOf(a.place.id) - o.indexOf(b.place.id)); startNav(false, saved!.index); } }, icon('nav'), `Riprendi ${tripName(resume).toLowerCase()}`) : null,
    h('h1', {}, 'Scegli il giro'),
    h('div', { class: 'seg' }, tab('andata', 'Andata'), tab('ritorno', 'Ritorno')),
    h('ul', { class: 'trips' }, ...rows),
    h('button', { type: 'button', class: 'link', onclick: () => editPlace(festa, home) }, 'Sposta la festa')));
  const seen = new Map(trips.filter((t) => t.dir === dir).flatMap((t) => t.stops.map((s) => [s.place.id, s] as const)));
  markers.forEach((m) => m.remove());
  showMarkers([]);
  for (const s of seen.values()) markers.push(new Marker({ element: h('div', { class: 'stop' }, h('span', {}, String(trips.filter((t) => t.dir === dir && t.stops.some((x) => x.place.id === s.place.id)).map((t) => t.n).join(' ')))), anchor: 'bottom' }).setLngLat(s.place.point).addTo(map));
  requestAnimationFrame(() => fit([festa.point, ...[...seen.values()].map((s) => s.place.point)]));
}

function openTrip(t: Trip) {
  trip = t; plan = makePlan(t);
  const { stops, legs } = plan, km = legs.reduce((s, l) => s + l.dist, 0), time = legs.reduce((s, l) => s + l.time, 0);
  const leg = (i: number) => h('span', { class: 'leg' }, `${formatTime(legs[i]!.time)}, ${formatDist(legs[i]!.dist)}`);
  render('trip', h('div', { class: 'scroll' },
    h('div', { class: 'head' }, h('div', {}, h('h1', {}, tripName(t)), h('p', {}, `${formatTime(time)}, ${formatDist(km)} dalla festa alla festa`)), h('button', { type: 'button', class: 'round', 'aria-label': 'Torna ai giri', onclick: home }, icon('close'))),
    h('ol', { class: 'line' },
      h('li', { class: 'end' }, h('b', {}, 'Partenza dalla festa'), festa.uncertain ? h('p', { class: 'note' }, 'Posizione da confermare') : null),
      ...stops.map((s, i) => h('li', {}, h('div', { class: 'row' }, h('b', {}, s.place.label), leg(i)),
        h('p', { class: 'who' }, s.riders.map((r) => r.name).join(', ')),
        ...s.riders.filter((r) => r.note).map((r) => h('p', { class: 'note' }, `${r.name}: ${r.note}`)),
        h('button', { type: 'button', class: 'link', onclick: () => editPlace(s.place, () => openTrip(t)) }, 'Sposta il punto'))),
      h('li', { class: 'end' }, h('div', { class: 'row' }, h('b', {}, t.dir === 'andata' ? 'Arrivo alla festa' : 'Ritorno alla festa'), leg(stops.length))))),
  h('div', { class: 'actions' },
    h('button', { type: 'button', class: 'btn main', id: 'go', onclick: () => (festa.uncertain ? editPlace(festa, () => { openTrip(t); }) : startNav(false)) }, icon('nav'), 'Avvia'),
    h('button', { type: 'button', class: 'btn', id: 'preview', onclick: () => startNav(true) }, icon('play'), 'Anteprima')));
  requestAnimationFrame(showPlan);
}

/** Sposta la festa o una fermata: cercando il civico, trascinando la mappa o con il GPS. */
function editPlace(p: Place, back: () => void) {
  let road = p.road;
  const pad = () => (side() ? { left: 402, top: 0, bottom: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 });
  const goTo = (pt: LonLat) => map.easeTo({ center: pt, zoom: 18, pitch: 0, bearing: 0, padding: pad(), duration: 500 });
  const found = h('div', { class: 'found' });
  const input = h('input', { class: 'search', id: 'address', type: 'search', autocomplete: 'off', placeholder: p === festa ? 'Statale Romana Sud, numero civico' : 'Via e numero civico', 'aria-label': 'Cerca via e numero civico',
    oninput: () => { road = undefined; found.replaceChildren(...search(input.value).map((r) => h('button', { type: 'button', onclick: () => { road = roadFor(r.street); goTo(r.point); found.replaceChildren(); input.value = r.text; input.blur(); } }, r.text))); } });
  render('place', h('div', { class: 'scroll' },
    h('div', { class: 'head' }, h('div', {}, h('h1', {}, p === festa ? 'Dov’è la festa?' : p.label), h('p', {}, 'Cerca il civico, oppure trascina la mappa finché il segnaposto è sull’ingresso.')), h('button', { type: 'button', class: 'round', 'aria-label': 'Annulla', onclick: () => { map.setPadding({ left: 0, top: 0, right: 0, bottom: 0 }); back(); } }, icon('close'))),
    input, found),
  h('div', { class: 'actions' },
    h('button', { type: 'button', class: 'btn main', id: 'save-place', onclick: () => {
      const r = $('map').getBoundingClientRect(), c = map.unproject([r.width / 2 + (side() ? 201 : 0), r.height / 2]), pt: LonLat = [c.lng, c.lat];
      if (!net.contains(pt)) return toast('Il punto è fuori dalla zona di Carpi coperta dalla mappa.');
      moved[p.id] = { point: pt, road }; store.set('positions', moved); plans.clear();
      for (const q of [festa, ...trips.flatMap((t) => t.stops.map((s) => s.place))]) if (q.id === p.id) applyMoved(q);
      map.setPadding({ left: 0, top: 0, right: 0, bottom: 0 }); toast('Posizione salvata'); back();
    } }, 'Salva posizione'),
    h('button', { type: 'button', class: 'btn', onclick: () => { if (gps.last) { road = undefined; goTo(gps.last.point); } else { wantHere = goTo; gps.start(); toast('Cerco la tua posizione'); } } }, 'Sono qui')));
  markers.forEach((m) => m.remove()); goTo(p.point);
}
function search(text: string) {
  const words = normalize(text).split(' ').filter(Boolean), num = words.length && /^\d/.test(words[words.length - 1]!) ? words.pop()! : '';
  if (!words.length) return [];
  const out: { text: string; street: string; point: LonLat }[] = [];
  for (const [street, list] of Object.entries(addresses)) {
    const n = normalize(street).split(' ');
    if (!words.every((w) => n.some((x) => x.startsWith(w)))) continue;
    for (let i = 0; i < list.length && out.length < 60; i += 3) {
      const c = String(list[i]), k = c.toLowerCase().replace('/', '');
      if (num ? k === num || k.replace(/\D.*$/, '') === num : i === 0) out.push({ text: num ? `${street} ${c}` : street, street, point: [Number(list[i + 1]) / 1e5, Number(list[i + 2]) / 1e5] });
    }
  }
  return out.sort((a, b) => a.text.length - b.text.length).filter((x, i, a) => a.findIndex((y) => y.text === x.text) === i).slice(0, 5);
}
/** Il nome della strada nella rete che corrisponde alla via di un civico. */
function roadFor(street: string) {
  const a = new Set(normalize(street).split(' '));
  return net.edges.find((e) => e.name && normalize(e.name).split(' ').every((w) => a.has(w)))?.name;
}

// ---------------------------------------------------------------- navigazione
interface Nav {
  sim: boolean; index: number; route: Route | null; tracker: Tracker | null; talk: Announcer; progress: Progress | null;
  fixTime: number; speed: number; along: number; bearing: number; zoom: number; follow: boolean; raw: LonLat | null; drawn: number; lastReroute: number; full: boolean; marker: Marker | null;
  /** Alla fermata: riparte da sola se l'auto si allontana, così non serve toccare lo schermo. */
  leave: { from: LonLat; go: () => void } | null;
}
let nav: Nav | null = null, preview: Preview | null = null, wantHere: ((p: LonLat) => void) | null = null;

function startNav(sim: boolean, index = 0) {
  if (!trip || !plan) return;
  nav = { sim, index, route: null, tracker: null, talk: new Announcer(), progress: null, fixTime: 0, speed: 0, along: 0, bearing: 0, zoom: 17, follow: true, raw: null, drawn: 0, lastReroute: 0, full: false, marker: null, leave: null };
  dot?.remove(); dot = null;
  awake.set(true);
  voice.say(sim ? 'Anteprima del percorso' : `${tripName(trip)}. Si parte.`, true);
  render('nav');
  showMarkers(plan.stops, index);
  if (sim) { preview = new Preview(onFix, 2); beginLeg(plan.legs[index]!); }
  else { waiting('Cerco il segnale GPS. Tieni il telefono vicino al parabrezza.'); gps.last = null; gps.stop(); gps.start(); }
  requestAnimationFrame(frame);
}
const destination = () => targets(trip!, plan!.stops)[nav!.index]!;

function waiting(text: string) { banner.className = 'wait'; banner.replaceChildren(h('div', { class: 'now' }, text)); drawEta(); }

function beginLeg(route: Route) {
  const n = nav!;
  n.route = route; n.tracker = new Tracker(route); n.talk = new Announcer(); n.along = 0; n.progress = n.tracker.at(0); n.drawn = -1; n.fixTime = performance.now();
  n.bearing = n.progress.bearing;
  if (!n.sim) store.set('active', { id: trip!.id, order: plan!.stops.map((s) => s.place.id), index: n.index, time: Date.now() });
  const first = route.steps[1];
  voice.say(`${phrase(route.steps[0]!, true)}.${first && first.kind !== 'arrive' ? ` Poi, tra ${spokenDist(first.at)}, ${lower(phrase(first, true))}.` : ''}`);
  n.talk.check(n.progress, 0); // la prima manovra è già stata detta: non ripeterla subito
  if (n.sim) preview!.drive(route);
  draw();
}
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Percorso dalla posizione attuale alla prossima fermata. */
function routeFrom(f: Fix, to: Place): Route | null {
  const heading = (f.speed ?? 0) > 2 && f.heading !== null ? f.heading : undefined, s = net.snap(f.point, { heading }), t = snapPlace(to), p = s && t && net.route(s, t, heading);
  return p ? describe(net, p, to.point) : null;
}

function onFix(f: Fix) {
  if (wantHere) { wantHere(f.point); wantHere = null; }
  if (!nav || !trip || !plan) { if (view !== 'nav' && view !== 'stop') idleDot(f); return; }
  const n = nav; n.speed = f.speed ?? 0; n.raw = f.point; n.fixTime = performance.now();
  if (view === 'stop' && n.leave && n.speed > 4 && f.accuracy < 50 && dist(f.point, n.leave.from) > 90) return n.leave.go();
  if (view !== 'nav') return;
  if (!n.sim && !net.contains(f.point)) { n.tracker = null; n.route = null; return waiting('Sei fuori dalla zona di Carpi coperta dalla mappa. La guida parte appena ci entri.'); }
  if (!n.tracker) {
    if (f.accuracy > 150) return waiting('Segnale GPS debole. Aspetto una posizione più precisa.');
    // si parte da dove è l'auto: se conviene, le fermate cambiano ordine
    if (n.index === 0 && plan.stops.length > 1 && !store.get<unknown>('active', null)) {
      const here: Place = { id: 'qui', label: '', point: f.point }, a = bestOrder(net, here, plan.stops, festa);
      if (a.stops[0] !== plan.stops[0] && dist(f.point, festa.point) > 500) { plan.stops = a.stops; showMarkers(plan.stops); }
    }
    const r = routeFrom(f, destination());
    return r ? beginLeg(r) : waiting('Non trovo una strada da qui. Spostati su una via percorribile.');
  }
  if (f.accuracy > 100) return; // posizione troppo vaga (gallerie, palazzi): si aspetta la prossima
  let p = n.tracker.update(f);
  if (p.lost && performance.now() - n.lastReroute > 4000) {
    const r = routeFrom(f, destination()); n.lastReroute = performance.now();
    if (r) { n.route = r; n.tracker = new Tracker(r); n.talk = new Announcer(); n.along = 0; n.drawn = -1; p = n.tracker.update(f); voice.say('Ricalcolo il percorso.', true); }
  }
  n.progress = p;
  const near = dist(f.point, destination().point);
  if (p.left < 14 || (p.left < 45 && n.speed < 2.5) || (near < 25 && p.left < 120)) return arrive();
  const say = n.talk.check(p, n.speed);
  if (say) announce(p, say);
  draw();
}

function announce(p: Progress, when: 'far' | 'near' | 'now') {
  if (p.next.kind === 'arrive') return voice.say(`Tra poco arrivi: ${destination().label}. ${phrase(p.next, true)}.`, true);
  const what = phrase(p.next, true), then = p.after && p.after.kind !== 'arrive' && p.after.at - p.next.end < 90 ? `, poi ${lower(phrase(p.after, true))}` : '';
  voice.say(when === 'now' ? `${what}${then}.` : `Tra ${spokenDist(p.toNext)}, ${lower(what)}${when === 'near' ? then : ''}.`, when === 'now');
}

function draw() {
  const n = nav!, p = n.progress!;
  const s = p.next, road = s.kind === 'arrive' ? destination().label : phrase(s);
  banner.className = '';
  const then = p.after && p.after.kind !== 'arrive' && p.after.at - s.end < 160 ? p.after : null;
  banner.replaceChildren(h('div', { class: 'now' }, h('span', { class: 'ico' }, turnIcon(s)), h('div', {}, h('div', { class: 'far' }, formatDist(p.toNext)), h('div', { class: 'road' }, road))),
    ...(then ? [h('div', { class: 'then' }, 'Poi', turnIcon(then as Step), then.road)] : []));
  const lim = [...n.route!.limits].reverse().find((l) => l.at <= p.along + 5)?.limit ?? 0, kmh = Math.round((n.sim ? n.speed / 2 : n.speed) * 3.6);
  speedBox.replaceChildren(h('div', { class: `v${lim && kmh > lim + 3 ? ' over' : ''}` }, String(kmh), h('small', {}, 'km/h')), ...(lim ? [h('div', { class: 'limit', 'aria-label': `Limite ${lim}` }, String(lim))] : []));
  drawEta();
}

/** Barra in basso. I pulsanti si creano una volta sola: se cambiassero a ogni posizione GPS, un tocco potrebbe andare perso. */
let eta: { box: HTMLElement; time: HTMLElement; info: HTMLElement; to: HTMLElement } | null = null;
function drawEta() {
  const n = nav!, p = n.progress, to = destination();
  if (!eta || eta.box.parentNode !== sheet) {
    const time = h('b'), info = h('span'), where = h('span', { class: 'to' });
    const more = h('button', { type: 'button', class: 'round', onclick: () => { n.full = !n.full; stopList(more); } });
    eta = { time, info, to: where, box: h('div', { class: 'eta' }, h('button', { type: 'button', class: 'round', 'aria-label': 'Termina la navigazione', onclick: stopNav }, icon('close')), h('div', {}, time, info, where), more) };
    sheet.prepend(eta.box); stopList(more);
  }
  const at = p ? new Date(Date.now() + p.timeLeft * 1000).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '';
  eta.time.textContent = p ? formatTime(p.timeLeft) : '--';
  eta.info.textContent = p ? `${formatDist(p.left)}, arrivo ${at}` : '';
  eta.to.textContent = `Verso ${to === festa ? 'la festa' : to.label}`;
}
/** Apre o chiude l'elenco delle fermate sotto la barra. */
function stopList(more: HTMLElement) {
  const n = nav!;
  more.setAttribute('aria-label', n.full ? 'Chiudi le fermate' : 'Mostra le fermate'); more.setAttribute('aria-expanded', String(n.full)); more.replaceChildren(icon(n.full ? 'down' : 'list'));
  sheet.querySelector('.scroll')?.remove();
  if (n.full) sheet.append(h('div', { class: 'scroll' }, h('h1', {}, tripName(trip!)),
    h('ol', { class: 'line' }, ...targets(trip!, plan!.stops).map((x, i) => h('li', { class: `${x === festa ? 'end' : ''} ${i < n.index ? 'past' : ''}` }, h('b', {}, x === festa ? 'Festa' : x.label), h('p', { class: 'who' }, plan!.stops[i]?.riders.map((r) => r.name).join(', ') ?? '')))),
    h('button', { type: 'button', class: 'btn small', onclick: () => { n.full = false; arrive(); } }, 'Sono già arrivato a questa tappa')));
}

/** Muove l'auto e la telecamera a ogni fotogramma, fra una posizione GPS e la successiva. */
let lastFrame = 0;
function frame(t: number) {
  const n = nav; if (!n) return;
  const dt = Math.min(0.1, (t - lastFrame) / 1000); lastFrame = t;
  if (view === 'nav' && n.route && n.progress) {
    const p = n.progress, off = p.off > 45 && n.raw, ahead = Math.min(n.route.dist, p.along + n.speed * Math.min(1.4, (performance.now() - n.fixTime) / 1000));
    n.along += (ahead - n.along) * Math.min(1, dt * (Math.abs(ahead - n.along) > 150 ? 60 : 3.2));
    const pos = off ? n.raw! : pointAt(n.route.coords, n.route.cum, n.along), b = bearingAt(n.route.coords, n.route.cum, n.along, 22);
    n.bearing += angleDiff(n.bearing, b) * Math.min(1, dt * 3.5);
    if (!n.marker) n.marker = new Marker({ element: h('div', { class: 'puck' }, puck()), rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(pos).addTo(map);
    n.marker.setLngLat(pos).setRotation(b);
    if (n.follow) {
      const v = n.sim ? n.speed / 2 : n.speed, want = p.toNext < 140 ? 18 : v > 17 ? 16.4 : v > 9 ? 17 : 17.5;
      n.zoom += (want - n.zoom) * Math.min(1, dt * 0.9);
      const H = map.getContainer().clientHeight;
      map.jumpTo({ center: pos, bearing: n.bearing, zoom: n.zoom, pitch: 55, padding: side() ? { top: H * 0.35, bottom: 0, left: 402, right: 0 } : { top: H * 0.42, bottom: sheet.offsetHeight, left: 0, right: 0 } });
    }
    if (Math.abs(n.along - n.drawn) > 6) { n.drawn = n.along; splitRoute(n.route, n.along, pos); }
  }
  requestAnimationFrame(frame);
}
function splitRoute(r: Route, s: number, pos: LonLat) {
  const i = r.cum.findIndex((c) => c > s), k = i < 0 ? r.coords.length : i;
  setData('done', line([...r.coords.slice(0, k), pos])); setData('route', line([pos, ...r.coords.slice(k)]));
}
function overview() {
  const n = nav!; if (!n.route) return;
  n.follow = false; map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); fit(n.route.coords.slice(Math.max(0, n.route.cum.findIndex((c) => c > n.along) - 1))); buttons();
}

function arrive() {
  const n = nav!, t = trip!, stops = plan!.stops, stop = stops[n.index], next = targets(t, stops)[n.index + 1];
  preview?.stop();
  n.marker?.remove(); n.marker = null;
  map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
  const place = destination(), lastDrop = t.dir === 'ritorno' && n.index === stops.length - 1;
  voice.say(stop ? `Sei arrivato. ${place.label}. ${verb(t)} ${people(stop.riders.length)}.` : 'Sei arrivato alla festa. Giro completato.', true);
  if (!n.sim && (!stop || lastDrop)) { done[t.id] = Date.now(); store.set('done', done); }
  const go = () => {
    n.leave = null; n.index++; n.progress = null; n.route = null; n.tracker = null; n.follow = true; n.full = false; showMarkers(stops, n.index); render('nav');
    if (n.sim) beginLeg(plan!.legs[n.index]!); else if (gps.last) onFix(gps.last); else waiting('Cerco il segnale GPS.');
  };
  n.leave = stop && !lastDrop && !n.sim ? { from: n.raw ?? place.point, go } : null;
  if (!stop) {
    const rest = trips.filter((x) => x.dir === t.dir && !done[x.id]);
    render('stop', h('div', { class: 'scroll' }, h('h1', {}, 'Sei alla festa'), h('p', {}, `${tripName(t)}: completato.`)),
      h('div', { class: 'actions' }, rest[0] && !n.sim ? h('button', { type: 'button', class: 'btn main', onclick: () => { const x = rest[0]!; endNav(); openTrip(x); } }, `Prossimo: giro ${rest[0].n}`) : null, h('button', { type: 'button', class: `btn${rest[0] && !n.sim ? '' : ' main'}`, onclick: stopNav }, 'Tutti i giri')));
    if (!n.sim) store.set('active', null);
  } else {
    const rows = stop.riders.map((r) => { const b = h('button', { type: 'button', 'aria-pressed': false, onclick: () => b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')) }, h('i', {}, icon('check')), r.name); return h('li', {}, b); });
    render('stop', h('div', { class: 'scroll' }, h('h1', {}, place.label), h('p', {}, `${verb(t)} ${people(stop.riders.length)}`), h('ul', { class: 'people' }, ...rows)),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn main', id: 'next', onclick: go }, icon('nav'), next === festa ? (t.dir === 'andata' ? 'Vai alla festa' : 'Torna alla festa') : `Vai a ${next!.label}`),
        lastDrop ? h('button', { type: 'button', class: 'btn', onclick: stopNav }, 'Fine') : null));
  }
  setData('route', line([])); setData('done', line([]));
  map.easeTo({ center: place.point, zoom: 18.2, pitch: 0, bearing: 0, duration: 700, padding: side() ? { left: 402, top: 0, bottom: 0, right: 0 } : { top: 0, left: 0, right: 0, bottom: sheet.offsetHeight } });
}
function endNav() {
  preview?.stop(); nav?.marker?.remove(); if (nav && !nav.sim) store.set('active', null);
  nav = null; awake.set(false); voice.stop(); map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
}
function stopNav() { const t = trip, finished = view === 'stop'; endNav(); if (t && !finished) openTrip(t); else home(); }

// ---------------------------------------------------------------- posizione
function idleDot(f: Fix) {
  if (!dot) dot = new Marker({ element: h('div', { class: 'dot' }) }).setLngLat(f.point).addTo(map);
  dot.setLngLat(f.point);
}
function locate() {
  const show = (p: LonLat) => (net.contains(p) ? map.easeTo({ center: p, zoom: 16.5, duration: 600 }) : toast('Sei fuori dalla zona di Carpi coperta dalla mappa.'));
  if (gps.last) show(gps.last.point); else { wantHere = show; gps.start(); toast('Cerco la tua posizione'); }
}
const gps = new Gps(onFix, (e: GpsError) => {
  const text = e === 'denied' ? 'Il telefono blocca la posizione. Consentila per questo sito nelle impostazioni del browser, poi riprova.' : 'Nessun segnale GPS. Spostati all’aperto.';
  if (nav && !nav.sim && view === 'nav' && !nav.tracker) waiting(text); else toast(text, 6000);
});

// ---------------------------------------------------------------- avvio
async function load<T>(url: string, from: number, to: number): Promise<T> {
  const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`);
  const bar = $('bar') as HTMLProgressElement, size = { '/data/map.json': 4.95e6, '/data/roads.json': 4.9e5, '/data/addresses.json': 6e5 }[url] ?? 1e6, reader = r.body!.getReader(), parts: Uint8Array<ArrayBuffer>[] = [];
  for (let got = 0; ;) { const { done: end, value } = await reader.read(); if (end) break; parts.push(value); got += value.length; bar.value = Math.max(bar.value, from + (to - from) * Math.min(1, got / size)); }
  return JSON.parse(await new Blob(parts).text()) as T;
}
async function boot() {
  setTheme(theme);
  const roads = await load<RoadsFile>('/data/roads.json', 0, 10);
  addresses = await load('/data/addresses.json', 10, 20);
  layers = await load('/data/map.json', 20, 95);
  net = new RoadNet(roads);
  layers.number = { type: 'FeatureCollection', features: Object.values(addresses).flatMap((l) => Array.from({ length: l.length / 3 }, (_, i) => ({ type: 'Feature' as const, properties: { n: l[i * 3] }, geometry: { type: 'Point' as const, coordinates: [Number(l[i * 3 + 1]) / 1e5, Number(l[i * 3 + 2]) / 1e5] } }))) };
  await document.fonts.load('16px "Google Sans Flex Variable"').catch(() => null);
  const [w, s, e, n] = net.bbox;
  map = new MapGL({ container: 'map', style: buildStyle(theme, layers), center: festa.point, zoom: 13, minZoom: 11, maxZoom: 20, maxPitch: 65, maxBounds: [[w - 0.12, s - 0.16], [e + 0.12, n + 0.1]],
    pixelRatio: Math.min(devicePixelRatio, 2.5), attributionControl: false, fadeDuration: 150, dragRotate: true });
  map.addControl(new AttributionControl({ compact: true, customAttribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>, <a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noopener">Overture Maps</a>, civici ANNCSU' }), 'bottom-left');
  map.on('dragstart', () => { if (nav && nav.follow && view === 'nav') { nav.follow = false; map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); buttons(); } });
  map.once('styledata', poiImages);
  home();
  if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') gps.start(); }).catch(() => null);
  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => null);
}
boot().catch((e: unknown) => { console.error(e); $('loading').replaceChildren(h('p', {}, 'La mappa non si è caricata.'), h('button', { type: 'button', class: 'btn main', onclick: () => location.reload() }, 'Riprova')); });
