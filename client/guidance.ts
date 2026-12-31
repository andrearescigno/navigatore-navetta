import { angleDiff, bearingAt, cumulative, pointAt, type LonLat } from './geo';
import type { Path, RoadNet } from './roads';

export type Turn = 'straight' | 'slight-left' | 'slight-right' | 'left' | 'right' | 'sharp-left' | 'sharp-right' | 'uturn' | 'keep-left' | 'keep-right';

export interface Step {
  kind: 'depart' | 'turn' | 'roundabout' | 'arrive';
  at: number;            // metri dall'inizio del percorso
  end: number;           // dove la manovra finisce (per le rotonde: l'uscita)
  turn: Turn;
  exit?: number;         // numero dell'uscita della rotonda
  angle: number;         // quanto si gira, in gradi
  road: string;          // strada che si prende
}

export interface Route {
  coords: LonLat[]; cum: number[]; dist: number; time: number;
  steps: Step[];
  /** Limiti di velocità lungo il percorso: da `at` in poi vale `limit` (0 = sconosciuto). */
  limits: { at: number; limit: number; road: string }[];
}

const turnOf = (a: number): Turn => {
  const x = Math.abs(a), r = a > 0;
  if (x < 25) return 'straight';
  if (x < 50) return r ? 'slight-right' : 'slight-left';
  if (x < 125) return r ? 'right' : 'left';
  if (x < 165) return r ? 'sharp-right' : 'sharp-left';
  return 'uturn';
};

/** Trasforma un percorso in linea, manovre e limiti. */
export function describe(net: RoadNet, path: Path, target?: LonLat): Route {
  const coords: LonLat[] = [], starts: number[] = [];
  let run = 0;
  for (const p of path.pieces) {
    const e = net.edges[p.edge]!, back = p.to < p.from, lo = Math.min(p.from, p.to), hi = Math.max(p.from, p.to);
    const mid = e.coords.filter((_, i) => e.cum[i]! > lo + 0.5 && e.cum[i]! < hi - 0.5);
    const c = [pointAt(e.coords, e.cum, p.from), ...(back ? mid.reverse() : mid), pointAt(e.coords, e.cum, p.to)];
    starts.push(run); run += hi - lo;
    coords.push(...(coords.length ? c.slice(1) : c));
  }
  if (coords.length < 2) coords.push(coords[0]!);
  const cum = cumulative(coords), total = cum[cum.length - 1]!, n = path.pieces.length;
  const label = (i: number) => {
    // il nome della strada presa: il primo tratto non anonimo entro 60 m. Un vialetto senza nome resta senza nome:
    // con quello della strada dopo, la voce la annuncerebbe prima e dalla parte sbagliata
    const first = net.edges[path.pieces[i]!.edge]!;
    if (first.service && !first.name) return '';
    for (let j = i; j < n && starts[j]! - starts[i]! < 60; j++) {
      const e = net.edges[path.pieces[j]!.edge]!;
      if (e.ring) break;
      if (e.name || e.ref) return e.name || e.ref;
    }
    return '';
  };
  const dirOf = (i: number) => { const p = path.pieces[i]!; return 2 * p.edge + (p.to < p.from ? 1 : 0); };
  const nodeAfter = (i: number) => { const d = dirOf(i), e = net.edges[d >> 1]!; return d & 1 ? e.a : e.b; };

  const steps: Step[] = [{ kind: 'depart', at: 0, end: 0, turn: 'straight', angle: 0, road: label(0) }];
  for (let i = 0; i < n - 1; i++) {
    const cur = net.edges[path.pieces[i]!.edge]!, next = net.edges[path.pieces[i + 1]!.edge]!, at = starts[i + 1]!, last = steps[steps.length - 1]!;
    if (next.ring && !cur.ring) {
      let j = i + 1, exit = 0;
      for (; j < n - 1; j++) {
        const o = net.out[nodeAfter(j)]!.filter((d) => !net.edges[d >> 1]!.ring && !net.edges[d >> 1]!.isPrivate);
        if (o.length) exit++;
        if (!net.edges[path.pieces[j + 1]!.edge]!.ring) break;
      }
      if (j === n - 1) break; // si arriva dentro la rotonda
      const end = starts[j + 1]!;
      const angle = angleDiff(bearingAt(coords, cum, Math.max(0, at - 30), 20), bearingAt(coords, cum, Math.min(total, end + 10), 20));
      steps.push({ kind: 'roundabout', at, end, exit, angle, turn: turnOf(angle), road: label(j + 1) });
      i = j;
      continue;
    }
    if (next.ring || at - last.end < 18 && last.kind !== 'depart') continue; // già compreso nella manovra precedente
    const inB = bearingAt(coords, cum, Math.max(0, at - 16), 14), outB = bearingAt(coords, cum, Math.min(total, at + 18), 14);
    const angle = angleDiff(inB, outB), here = angleDiff(net.dirBearing(dirOf(i), true), net.dirBearing(dirOf(i + 1), false));
    const uturn = path.pieces[i]!.edge === path.pieces[i + 1]!.edge;
    const others = net.out[nodeAfter(i)]!.filter((d) => d >> 1 !== path.pieces[i]!.edge && d >> 1 !== path.pieces[i + 1]!.edge);
    const real = others.filter((d) => next.service || !(net.edges[d >> 1]!.service || net.edges[d >> 1]!.isPrivate));
    if (uturn) { steps.push({ kind: 'turn', at, end: at, turn: 'uturn', angle: 180, road: label(i + 1) }); continue; }
    if (!real.length && (cur.name === next.name || Math.abs(angle) < 60 || !others.length)) continue; // curva della stessa strada
    const straightest = real.map((d) => angleDiff(net.dirBearing(dirOf(i), true), net.dirBearing(d, false)));
    if (Math.abs(angle) >= 40) {
      const sameRoad = !!cur.name && cur.name === next.name && Math.abs(here) < 30 && straightest.every((a) => Math.abs(a) > Math.abs(here) + 25);
      if (!sameRoad) steps.push({ kind: 'turn', at, end: at, turn: turnOf(angle), angle, road: label(i + 1) });
    } else {
      // biforcazione: un'altra strada prosegue quasi dritta
      if (cur.name && cur.name === next.name && Math.abs(here) < 15 && !next.link) continue;
      const rival = straightest.filter((a) => Math.abs(a) < 45).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
      if (rival !== undefined && Math.abs(angleDiff(rival, here)) > 8 && (Math.abs(rival) < Math.abs(here) + 12 || next.link))
        steps.push({ kind: 'turn', at, end: at, turn: here > rival ? 'keep-right' : 'keep-left', angle, road: label(i + 1) });
    }
  }
  let side = 0;
  if (target) side = angleDiff(bearingAt(coords, cum, Math.max(0, total - 12), 12), bearingAt([coords[coords.length - 1]!, target], cumulative([coords[coords.length - 1]!, target]), 0));
  steps.push({ kind: 'arrive', at: total, end: total, angle: side, turn: side > 25 && side < 155 ? 'right' : side < -25 && side > -155 ? 'left' : 'straight', road: '' });
  const limits: Route['limits'] = [];
  path.pieces.forEach((p, i) => {
    const e = net.edges[p.edge]!, road = e.name || e.ref, l = limits[limits.length - 1];
    if (!l || l.limit !== e.limit || l.road !== road) limits.push({ at: starts[i]!, limit: e.limit, road });
  });
  return { coords, cum, dist: total, time: path.time, steps, limits };
}

const ORDINALS = ['', 'prima', 'seconda', 'terza', 'quarta', 'quinta', 'sesta', 'settima', 'ottava'];
const onto = (road: string) => (!road ? '' : /^(strada|tangenziale|bretella|S[SP]\d|raccordo)/i.test(road) ? ` su ${road}` : ` in ${road}`);

/** La manovra in parole. `spoken` scrive i numeri per esteso, per la voce. */
export function phrase(s: Step, spoken = false): string {
  switch (s.kind) {
    case 'depart': return s.road ? `Procedi${onto(s.road)}` : 'Procedi lungo il percorso';
    case 'arrive': return s.turn === 'right' ? 'Destinazione sulla destra' : s.turn === 'left' ? 'Destinazione sulla sinistra' : 'Destinazione raggiunta';
    case 'roundabout': {
      const n = spoken ? `la ${ORDINALS[s.exit!] ?? `${s.exit}ª`}` : `la ${s.exit}ª`;
      return `Alla rotonda prendi ${n} uscita${onto(s.road)}`;
    }
    default: {
      const t: Record<Turn, string> = { straight: 'Prosegui dritto', left: 'Svolta a sinistra', right: 'Svolta a destra', 'slight-left': 'Svolta leggermente a sinistra', 'slight-right': 'Svolta leggermente a destra',
        'sharp-left': 'Svolta stretta a sinistra', 'sharp-right': 'Svolta stretta a destra', uturn: "Fai inversione a U", 'keep-left': 'Mantieni la sinistra', 'keep-right': 'Mantieni la destra' };
      return t[s.turn] + onto(s.road);
    }
  }
}

export const formatDist = (m: number) => (m < 1000 ? `${Math.max(0, m < 100 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`);
export const spokenDist = (m: number) => (m < 950 ? `${m < 100 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50} metri` : m < 1500 ? 'un chilometro' : `${(m / 1000).toFixed(1).replace('.', ' virgola ').replace(' virgola 0', '')} chilometri`);
export const formatTime = (s: number) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
