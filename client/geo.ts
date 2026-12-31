export type LonLat = [number, number];

// Proiezione piana locale: su pochi chilometri l'errore è trascurabile.
export const KX = 111320 * Math.cos((44.77 * Math.PI) / 180);
export const KY = 111132;

export const dist = (a: LonLat, b: LonLat) => Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);

/** Direzione da a verso b in gradi, 0 = nord, senso orario. */
export const bearing = (a: LonLat, b: LonLat) => (Math.atan2((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) * 180) / Math.PI;

/** Differenza fra due direzioni, da -180 a 180: positiva se si gira a destra. */
export const angleDiff = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;

export const lerp = (a: LonLat, b: LonLat, t: number): LonLat => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Punto del segmento a-b più vicino a p: frazione 0-1 e distanza in metri. */
export function project(p: LonLat, a: LonLat, b: LonLat): { t: number; d: number } {
  const bx = (b[0] - a[0]) * KX, by = (b[1] - a[1]) * KY, px = (p[0] - a[0]) * KX, py = (p[1] - a[1]) * KY;
  const l2 = bx * bx + by * by;
  const t = l2 ? Math.max(0, Math.min(1, (px * bx + py * by) / l2)) : 0;
  return { t, d: Math.hypot(px - bx * t, py - by * t) };
}

/** Distanze progressive lungo una linea. */
export function cumulative(c: LonLat[]): number[] {
  const r = [0];
  for (let i = 1; i < c.length; i++) r.push(r[i - 1]! + dist(c[i - 1]!, c[i]!));
  return r;
}

/** Indice del tratto che contiene la distanza s. */
export function segmentAt(cum: number[], s: number): number {
  let lo = 0, hi = cum.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cum[m]! <= s) lo = m; else hi = m - 1; }
  return Math.max(0, lo);
}

export function pointAt(c: LonLat[], cum: number[], s: number): LonLat {
  const i = segmentAt(cum, s), a = c[i]!, b = c[i + 1] ?? a, l = (cum[i + 1] ?? cum[i]!) - cum[i]!;
  return lerp(a, b, l ? Math.max(0, Math.min(1, (s - cum[i]!) / l)) : 0);
}

/** Direzione della linea attorno alla distanza s, mediata su `span` metri per ignorare le spezzature. */
export function bearingAt(c: LonLat[], cum: number[], s: number, span = 12): number {
  const end = cum[cum.length - 1]!, a = Math.max(0, Math.min(s, end - span)), b = Math.min(end, a + span);
  return bearing(pointAt(c, cum, a), pointAt(c, cum, b));
}
