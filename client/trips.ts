import type { LonLat } from './geo';
import type { RoadNet } from './roads';

export interface Person { id: number; nome: string; via_carico: string | null; via_scarico: string | null; giro_andata: number | null; giro_ritorno: number | null }
export interface TripsFile { festa: string; persone: Person[] }
export interface PlacesFile {
  festa: { label: string; detail: string; lat: number; lon: number; uncertain?: string };
  places: { id: string; label?: string; road?: string; lat?: number; lon?: number; match: string[]; note?: string }[];
}

export interface Place { id: string; label: string; detail?: string; road?: string; point: LonLat; uncertain?: string }
export interface Rider { id: number; name: string; note?: string }
export interface Stop { place: Place; riders: Rider[] }
export interface Trip { id: string; dir: 'andata' | 'ritorno'; n: number; stops: Stop[] }

export const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b(carpi|mo|41012)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

const title = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/(^|[\s'’])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());

/** Raggruppa le persone del file in giri e fermate. Si ferma se una via non è fra i luoghi verificati. */
export function buildTrips(trips: TripsFile, places: PlacesFile): { festa: Place; trips: Trip[] } {
  const byText = new Map<string, { id: string; note?: string }>(), byId = new Map<string, Place>();
  for (const p of places.places) {
    if (p.label) byId.set(p.id, { id: p.id, label: p.label, road: p.road, point: [p.lon!, p.lat!] });
    for (const m of p.match) byText.set(m, { id: p.id, note: p.note });
  }
  const out: Trip[] = [];
  for (const dir of ['andata', 'ritorno'] as const) {
    const groups = new Map<number, Map<string, Stop>>();
    for (const p of trips.persone) {
      const n = dir === 'andata' ? p.giro_andata : p.giro_ritorno, via = dir === 'andata' ? p.via_carico : p.via_scarico;
      if (n === null) continue;
      const hit = byText.get(normalize(via ?? ''));
      if (!hit) throw new Error(`Via non riconosciuta per la persona ${p.id}: "${via}". Aggiungila in data/places.json.`);
      const stops = groups.get(n) ?? new Map<string, Stop>(); groups.set(n, stops);
      const stop = stops.get(hit.id) ?? { place: byId.get(hit.id)!, riders: [] }; stops.set(hit.id, stop);
      stop.riders.push({ id: p.id, name: title(p.nome), ...(hit.note ? { note: hit.note } : {}) });
    }
    for (const [n, stops] of [...groups].sort((a, b) => a[0] - b[0])) out.push({ id: `${dir}-${n}`, dir, n, stops: [...stops.values()] });
  }
  const f = places.festa;
  return { festa: { id: 'festa', label: f.label, detail: f.detail, point: [f.lon, f.lat], uncertain: f.uncertain }, trips: out };
}

const permutations = <T,>(a: T[]): T[][] => (a.length < 2 ? [a] : a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));

/** L'ordine più veloce per partire da `start`, passare da tutte le fermate e finire in `end`. */
export function bestOrder(net: RoadNet, start: Place, stops: Stop[], end: Place): { stops: Stop[]; time: number; dist: number } {
  const memo = new Map<string, { time: number; dist: number }>();
  const leg = (a: Place, b: Place) => {
    const k = `${a.id}>${b.id}`; let r = memo.get(k);
    if (!r) {
      const s = net.snap(a.point, { road: a.road }), t = net.snap(b.point, { road: b.road }), p = s && t && net.route(s, t);
      memo.set(k, r = p ? { time: p.time, dist: p.dist } : { time: 1e6, dist: 0 });
    }
    return r;
  };
  let best = { stops, time: Infinity, dist: 0 };
  for (const o of permutations(stops)) {
    const seq = [start, ...o.map((s) => s.place), end];
    let time = 0, d = 0;
    for (let i = 1; i < seq.length; i++) { const l = leg(seq[i - 1]!, seq[i]!); time += l.time; d += l.dist; }
    if (time < best.time - 5) best = { stops: o, time, dist: d };
  }
  return best;
}
