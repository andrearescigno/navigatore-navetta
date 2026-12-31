import { angleDiff, bearing, bearingAt, dist, pointAt, project, type LonLat } from './geo';
import type { Route, Step } from './guidance';

export interface Fix { point: LonLat; accuracy: number; heading: number | null; speed: number | null; time: number }

export interface Progress {
  along: number;          // metri percorsi sul percorso
  point: LonLat;          // posizione agganciata al percorso
  bearing: number;
  off: number;            // distanza dal percorso
  next: Step; after: Step | undefined;
  toNext: number;         // metri alla prossima manovra
  left: number; timeLeft: number;
  lost: boolean;          // fuori percorso: va ricalcolato
}

/** Segue la posizione lungo un percorso e decide quando l'auto è uscita di strada. */
export class Tracker {
  along = 0;
  private strikes = 0;
  private lastTime = 0;
  constructor(readonly route: Route) {}

  update(f: Fix): Progress {
    const { coords, cum } = this.route, total = this.route.dist, dt = this.lastTime ? Math.min(10, (f.time - this.lastTime) / 1000) : 0;
    this.lastTime = f.time;
    const moving = (f.speed ?? 0) > 2 && f.heading !== null;
    const reach = 60 + Math.max(f.speed ?? 0, 12) * dt * 1.6 + f.accuracy;
    let best = this.search(f, this.along - 40, this.along + reach, moving);
    const limit = Math.max(28, Math.min(70, f.accuracy * 1.3));
    if (best.d > limit) { const all = this.search(f, 0, total, moving); if (all.d < limit * 0.8 && all.s > this.along - 60) best = all; }
    const wrongWay = moving && Math.abs(angleDiff(f.heading!, bearingAt(coords, cum, best.s))) > 120;
    // un singolo punto sbagliato non basta: servono 3 conferme (o una distanza enorme)
    if (best.d > limit || wrongWay) this.strikes += best.d > limit * 4 ? 2 : 1; else this.strikes = 0;
    if (best.d <= limit && !wrongWay) this.along = Math.max(best.s, this.along - 15);
    return this.at(this.along, best.d, this.strikes >= 3);
  }

  /** Lo stato a una certa distanza dall'inizio. */
  at(s: number, off = 0, lost = false): Progress {
    const { coords, cum, dist: total, time, steps } = this.route;
    const i = Math.max(1, steps.findIndex((x) => x.end > s + 3 || x.kind === 'arrive')), next = steps[i]!;
    const left = Math.max(0, total - s);
    return { along: s, point: pointAt(coords, cum, s), bearing: bearingAt(coords, cum, s), off, next, after: steps[i + 1], toNext: Math.max(0, next.at - s), left, timeLeft: total ? (time * left) / total : 0, lost };
  }

  private search(f: Fix, from: number, to: number, moving: boolean) {
    const { coords, cum } = this.route;
    let d = Infinity, s = this.along, score = Infinity;
    for (let i = 0; i < coords.length - 1; i++) {
      if (cum[i + 1]! < from || cum[i]! > to) continue;
      const p = project(f.point, coords[i]!, coords[i + 1]!), at = cum[i]! + p.t * (cum[i + 1]! - cum[i]!);
      let k = p.d + Math.abs(at - this.along) * 0.01;
      if (moving && dist(coords[i]!, coords[i + 1]!) > 1) k += Math.abs(angleDiff(f.heading!, bearing(coords[i]!, coords[i + 1]!))) * 0.12;
      if (k < score) { score = k; d = p.d; s = at; }
    }
    return { d, s };
  }
}

/** Decide quando parlare: lontano, vicino e al momento della manovra. */
export class Announcer {
  private said = new Set<string>();
  /** Restituisce il tipo di annuncio da fare ora, oppure null. */
  check(p: Progress, speed: number): 'far' | 'near' | 'now' | null {
    const id = `${p.next.kind}${Math.round(p.next.at)}`, v = Math.max(speed, 6), d = p.toNext;
    const say = (k: 'far' | 'near' | 'now', also: string[] = []) => { if (this.said.has(id + k)) return null; for (const x of [k, ...also]) this.said.add(id + x); return k; };
    if (p.next.kind === 'arrive') return d < 150 ? say('near', ['far']) : null;
    if (d < Math.max(28, v * 3)) return say('now', ['near', 'far']);
    if (d < Math.max(130, v * 12)) return say('near', ['far']);
    if (d < 420 && d > 260) return say('far');
    return null;
  }
}
