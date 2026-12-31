import { angleDiff, bearing, cumulative, dist, pointAt, project, type LonLat } from './geo';

export interface RoadsFile {
  bbox: [number, number, number, number];
  names: string[];
  nodes: number[];
  edges: [number, number, number, number, number, number, number, number[]][];
  bans: [number, number, number][];
}

export interface Edge {
  a: number; b: number; name: string; ref: string;
  speed: number; limit: number;
  fwd: boolean; bwd: boolean; ring: boolean; isPrivate: boolean; service: boolean; link: boolean;
  coords: LonLat[]; cum: number[]; len: number;
}

/** Un punto agganciato alla strada: arco e distanza dal suo inizio. */
export interface Snap { edge: number; at: number; point: LonLat; off: number }

/** Un pezzo di percorso: arco percorso da `from` a `to` (se from > to si va all'indietro). */
export interface Piece { edge: number; from: number; to: number }

export interface Path { pieces: Piece[]; dist: number; time: number }

const TURN = { left: 7, right: 4, uturn: 45, start: 25 };

export class RoadNet {
  edges: Edge[];
  /** Archi diretti che escono da ogni nodo: 2*arco + (1 se percorso all'indietro). */
  out: number[][] = [];
  bbox: RoadsFile['bbox'];
  private banned: Set<string>;
  private grid = new Map<number, number[]>();

  constructor(f: RoadsFile) {
    this.bbox = f.bbox;
    this.edges = f.edges.map(([a, b, n, r, speed, limit, flags, g]) => {
      const coords: LonLat[] = [];
      for (let i = 0, x = 0, y = 0; i < g.length; i += 2) { x += g[i]!; y += g[i + 1]!; coords.push([x / 1e6, y / 1e6]); }
      const cum = cumulative(coords);
      return { a, b, name: f.names[n]!, ref: f.names[r]!, speed, limit, fwd: !!(flags & 1), bwd: !!(flags & 2), ring: !!(flags & 4),
        isPrivate: !!(flags & 8), service: !!(flags & 16), link: !!(flags & 32), coords, cum, len: cum[cum.length - 1]! };
    });
    for (let i = 0; i < f.nodes.length / 2; i++) this.out.push([]);
    this.edges.forEach((e, i) => {
      if (e.fwd) this.out[e.a]!.push(2 * i);
      if (e.bwd) this.out[e.b]!.push(2 * i + 1);
      const seen = new Set<number>();
      for (let s = 0; s <= e.len + 50; s += 50) {
        const p = pointAt(e.coords, e.cum, Math.min(s, e.len)), k = this.cell(p);
        if (!seen.has(k)) { seen.add(k); const l = this.grid.get(k); if (l) l.push(i); else this.grid.set(k, [i]); }
      }
    });
    this.banned = new Set(f.bans.map((b) => b.join()));
  }

  private cell(p: LonLat, dx = 0, dy = 0) { return (Math.floor(p[0] * 700) + dx) * 100000 + Math.floor(p[1] * 1000) + dy; }

  contains(p: LonLat, margin = 0) {
    const [w, s, e, n] = this.bbox;
    return p[0] > w + margin && p[0] < e - margin && p[1] > s + margin && p[1] < n - margin;
  }

  /** Aggancia un punto alla strada. `road`: via preferita entro 120 m. `heading`: direzione di marcia. */
  snap(p: LonLat, opt: { road?: string; heading?: number } = {}): Snap | null {
    let best: Snap | null = null, score = Infinity;
    for (const r of [1, 3, 8]) {
      if (best) break;
      const ids = new Set<number>();
      for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) for (const i of this.grid.get(this.cell(p, x, y)) ?? []) ids.add(i);
      for (const i of ids) {
        const e = this.edges[i]!;
        for (let k = 0; k < e.coords.length - 1; k++) {
          const a = e.coords[k]!, b = e.coords[k + 1]!, { t, d } = project(p, a, b);
          let s = d;
          if (opt.road) s += (e.name || e.ref) === opt.road && d < 120 ? -200 : 0;
          else if (e.service || e.isPrivate) s += 15;
          if (opt.heading !== undefined) {
            const diff = Math.abs(angleDiff(opt.heading, bearing(a, b)));
            s += Math.min(e.fwd ? diff : 180, e.bwd ? 180 - diff : 180) * 0.35;
          }
          if (s < score) { score = s; best = { edge: i, at: e.cum[k]! + t * dist(a, b), point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], off: d }; }
        }
      }
    }
    return best;
  }

  /** Direzione di un arco diretto all'inizio (end = false) o alla fine. */
  dirBearing(d: number, end: boolean, span = 15): number {
    const e = this.edges[d >> 1]!, back = d & 1, l = e.len, s = Math.min(span, l);
    const p = (x: number) => pointAt(e.coords, e.cum, back ? l - x : x);
    return end ? bearing(p(l - s), p(l)) : bearing(p(0), p(s));
  }

  /** Quanto pesa un arco nella scelta: vialetti e strade private costano di più, così si usano solo se servono. */
  private cost(e: Edge, len: number) {
    return (len / (e.speed / 3.6)) * (e.isPrivate ? 6 : e.service ? 2.5 : 1);
  }

  /** Percorso più veloce fra due punti agganciati. `heading`: come è girata l'auto alla partenza. */
  route(from: Snap, to: Snap, heading?: number): Path | null {
    const E = this.edges, best = new Map<number, number>(), prev = new Map<number, number>(), heap = new Heap();
    const goal = (d: number) => d >> 1 === to.edge;
    const tail = (d: number) => (d & 1 ? E[to.edge]!.len - to.at : to.at);
    let done: { d: number; cost: number } | null = null, bestEnd = Infinity;
    const end = (d: number, cost: number) => { if (cost < bestEnd) { bestEnd = cost; done = { d, cost }; } };
    const s = E[from.edge]!;
    for (const back of [0, 1]) {
      if (back ? !s.bwd : !s.fwd) continue;
      const d = 2 * from.edge + back;
      let c = 0;
      if (heading !== undefined) {
        const p = pointAt(s.coords, s.cum, Math.max(0, from.at - 5)), q = pointAt(s.coords, s.cum, Math.min(s.len, from.at + 5));
        const b = back ? bearing(q, p) : bearing(p, q);
        if (Math.abs(angleDiff(heading, b)) > 100) c += TURN.start;
      }
      // stessa strada, più avanti nello stesso verso: si arriva senza incroci
      if (to.edge === from.edge && (back ? to.at <= from.at : to.at >= from.at)) end(-1 - back, c + this.cost(s, Math.abs(to.at - from.at)));
      c += this.cost(s, back ? from.at : s.len - from.at);
      best.set(d, c); heap.push(c, d);
    }
    while (heap.size) {
      const [c, d] = heap.pop();
      if (c >= bestEnd) break;
      if (c > (best.get(d) ?? Infinity)) continue;
      const e = E[d >> 1]!, n = d & 1 ? e.a : e.b, inB = this.dirBearing(d, true), exits = this.out[n]!;
      for (const o of exits) {
        const uturn = o >> 1 === d >> 1;
        if (uturn && exits.length > 1) continue;
        if (this.banned.has(`${d >> 1},${n},${o >> 1}`)) continue;
        const f = E[o >> 1]!, turn = angleDiff(inB, this.dirBearing(o, false));
        let k = c + (uturn ? TURN.uturn : f.ring || e.ring ? 2 : turn < -40 ? TURN.left : turn > 40 ? TURN.right : 0);
        if (goal(o)) { const x = k + this.cost(f, tail(o)); if (x < bestEnd) { prev.set(-10 - o, d); end(o, x); } }
        k += this.cost(f, f.len);
        if (k < (best.get(o) ?? Infinity)) { best.set(o, k); prev.set(o, d); heap.push(k, o); }
      }
    }
    if (!done) return null;
    const last: { d: number; cost: number } = done;
    if (last.d < 0) return this.finish([{ edge: from.edge, from: from.at, to: to.at }], last.cost);
    const chain = [last.d];
    for (let d = prev.get(-10 - last.d); d !== undefined; d = prev.get(d)) { chain.push(d); if (chain.length > 20000) return null; }
    chain.reverse();
    const pieces = chain.map((d, i): Piece => {
      const len = E[d >> 1]!.len, back = d & 1;
      return { edge: d >> 1, from: i === 0 ? from.at : back ? len : 0, to: i === chain.length - 1 ? to.at : back ? 0 : len };
    });
    return this.finish(pieces, last.cost);
  }

  /** Il tempo mostrato è quello di guida: toglie dal costo la penalità dei vialetti. */
  private finish(pieces: Piece[], cost: number): Path {
    let time = cost, total = 0;
    for (const p of pieces) { const e = this.edges[p.edge]!, len = Math.abs(p.to - p.from); total += len; time -= this.cost(e, len) - len / (e.speed / 3.6); }
    return { pieces, time, dist: total };
  }
}

/** Coda di priorità minima. */
class Heap {
  private k: number[] = []; private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    let i = this.k.length; this.k.push(key); this.v.push(val);
    while (i) { const p = (i - 1) >> 1; if (this.k[p]! <= this.k[i]!) break; this.swap(i, p); i = p; }
  }
  pop(): [number, number] {
    const r: [number, number] = [this.k[0]!, this.v[0]!], k = this.k.pop()!, v = this.v.pop()!;
    if (this.k.length) {
      this.k[0] = k; this.v[0] = v;
      for (let i = 0; ;) {
        let m = i; const l = 2 * i + 1;
        if (l < this.k.length && this.k[l]! < this.k[m]!) m = l;
        if (l + 1 < this.k.length && this.k[l + 1]! < this.k[m]!) m = l + 1;
        if (m === i) break; this.swap(i, m); i = m;
      }
    }
    return r;
  }
  private swap(i: number, j: number) {
    [this.k[i], this.k[j]] = [this.k[j]!, this.k[i]!]; [this.v[i], this.v[j]] = [this.v[j]!, this.v[i]!];
  }
}
