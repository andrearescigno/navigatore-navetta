import { readFileSync } from 'node:fs';
import { describe as suite, expect, it } from 'vitest';
import { bearingAt, dist, pointAt, type LonLat } from '../client/geo';
import { describe, phrase } from '../client/guidance';
import { RoadNet, type RoadsFile } from '../client/roads';
import { Announcer, Tracker, type Fix } from '../client/tracker';
import { bestOrder, buildTrips, normalize, type PlacesFile, type TripsFile } from '../client/trips';

const json = <T,>(p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8')) as T;
const net = new RoadNet(json<RoadsFile>('../public/data/roads.json'));
const file = json<TripsFile>('../data/trips.json');
const known = json<PlacesFile>('../data/places.json');
const { festa, trips } = buildTrips(file, known);
const place = (id: string) => { const p = known.places.find((x) => x.id === id && x.label)!; return { id, label: p.label!, road: p.road, point: [p.lon!, p.lat!] as LonLat }; };
const person = (id: number, via: string, giro: number) => ({ id, nome: `persona ${id}`, via_carico: via, via_scarico: null, giro_andata: giro, giro_ritorno: null });
const go = (a: { point: LonLat; road?: string }, b: { point: LonLat; road?: string }) =>
  describe(net, net.route(net.snap(a.point, a)!, net.snap(b.point, b)!)!, b.point);

suite('giri dal file', () => {
  it('mette ogni persona nei suoi giri e nessun altro', () => {
    for (const dir of ['andata', 'ritorno'] as const) {
      const key = dir === 'andata' ? 'giro_andata' : 'giro_ritorno';
      const got = trips.filter((t) => t.dir === dir).flatMap((t) => t.stops.flatMap((s) => s.riders.map((r) => `${r.id}:${t.n}`))).sort();
      expect(got).toEqual(file.persone.filter((p) => p[key] !== null).map((p) => `${p.id}:${p[key]}`).sort());
    }
  });
  it('riconosce le varianti della stessa via', () => {
    expect(normalize('Via Ravenna 7 Carpi, Mo 41012')).toBe(normalize('Via Ravenna,7'));
    const [t] = buildTrips({ festa: '', persone: [person(1, 'Via Ravenna,7', 1), person(2, 'via ravenna 7 carpi Mo 41012', 1), person(3, 'Via villa franca 5', 1)] }, known).trips;
    expect(t!.stops.map((s) => [s.place.id, s.riders.length])).toEqual([['ravenna-7', 2], ['villafranca-5', 1]]);
  });
  it('si ferma su una via sconosciuta', () => {
    expect(() => buildTrips({ festa: '', persone: [person(1, 'Via Inventata 1', 1)] }, known)).toThrow('Via Inventata 1');
  });
});

suite('mappa', () => {
  const map = json<Record<string, GeoJSON.FeatureCollection>>('../public/data/map.json');
  it('le strade hanno solo le classi che lo stile sa disegnare', () => {
    expect([...new Set(map.road!.features.map((f) => f.properties!.k as number))].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it('contiene solo la zona di Carpi dei giri, e ogni fermata ha almeno 700 m di margine', () => {
    for (const t of trips) for (const s of t.stops) expect(net.contains(s.place.point, 0.0065), s.place.label).toBe(true);
    expect(net.contains(festa.point, 0.0065)).toBe(true);
    for (const f of map.building!.features) if (f.geometry.type === 'Polygon') { const [x, y] = f.geometry.coordinates[0]![0]!; expect(x! > 10.81 && x! < 10.92 && y! > 44.72 && y! < 44.82).toBe(true); }
  });
});

suite('percorsi', () => {
  it('ogni fermata è agganciata alla sua via, a pochi metri', () => {
    for (const t of trips) for (const { place: p } of t.stops) {
      const s = net.snap(p.point, p)!;
      expect(net.edges[s.edge]!.name || net.edges[s.edge]!.ref, p.label).toBe(p.road);
      expect(s.off, p.label).toBeLessThan(90);
    }
  });
  it('la festa è al civico 98 di Romana Sud, e si parte e si arriva dal suo piazzale', () => {
    const street = json<Record<string, (string | number)[]>>('../public/data/addresses.json')['Strada Statale 413 Romana Sud']!, i = street.indexOf('98');
    expect(dist(festa.point, [(street[i + 1] as number) / 1e5, (street[i + 2] as number) / 1e5])).toBeLessThan(30);
    const s = net.snap(festa.point, festa)!, e = net.edges[s.edge]!;
    expect(s.off).toBeLessThan(15); expect(e.service && !e.isPrivate).toBe(true);
  });
  it('il tempo mostrato non contiene la penalità usata per evitare i vialetti', () => {
    const i = net.edges.findIndex((e) => e.service && !e.isPrivate && e.fwd && e.len > 60), e = net.edges[i]!;
    const p = net.route({ edge: i, at: 0, point: e.coords[0]!, off: 0 }, { edge: i, at: 60, point: pointAt(e.coords, e.cum, 60), off: 0 })!;
    expect(p.time).toBeCloseTo(60 / (e.speed / 3.6), 3);
  });
  it('uscendo dal piazzale della festa nomina la statale solo quando ci si entra', () => {
    const s = go(festa, place('ravenna-7')).steps.slice(0, 3).map((x) => [x.kind, x.turn, x.road]);
    expect(s).toEqual([['depart', 'straight', ''], ['turn', 'right', ''], ['turn', 'left', 'Strada Statale Romana Sud']]);
  });
  it('ogni tratta di ogni giro ha un percorso continuo', () => {
    for (const t of trips) {
      const seq = [festa, ...bestOrder(net, festa, t.stops, festa).stops.map((s) => s.place), festa];
      for (let i = 1; i < seq.length; i++) {
        const r = go(seq[i - 1]!, seq[i]!);
        expect(r.dist, t.id).toBeGreaterThan(20);
        for (let k = 1; k < r.coords.length; k++) expect(dist(r.coords[k - 1]!, r.coords[k]!)).toBeLessThan(700);
        expect(Math.abs(r.cum[r.cum.length - 1]! - r.dist)).toBeLessThan(5);
      }
    }
  });
  it('non percorre mai un senso vietato né una svolta vietata', () => {
    const bans = new Set(json<RoadsFile>('../public/data/roads.json').bans.map((b) => b.join()));
    const all = [festa, ...trips.flatMap((t) => t.stops.map((s) => s.place))];
    for (const a of all) for (const b of all) {
      if (a.id === b.id) continue;
      const p = net.route(net.snap(a.point, a)!, net.snap(b.point, b)!)!;
      p.pieces.forEach((x, i) => {
        const e = net.edges[x.edge]!; expect(x.to >= x.from ? e.fwd : e.bwd).toBe(true);
        const n = p.pieces[i + 1]; if (n) expect(bans.has([x.edge, x.to > x.from ? e.b : e.a, n.edge].join())).toBe(false);
      });
    }
  });
  it('gira nelle rotonde in senso antiorario', () => {
    for (const e of net.edges) if (e.ring) expect(e.fwd !== e.bwd).toBe(true);
  });
  // Distanze di Google Maps, 31/12/2026: il percorso più veloce qui deve essere paragonabile.
  it.each([
    ['festa', 'ravenna-7', 8911, 692], ['festa', 'iotti-6', 5021, 361], ['festa', 'correggio-28b', 6018, 367],
    ['muratori-27', 'festa', 4977, 376], ['renoir-14', 'villafranca-5', 1774, 236],
  ])('da %s a %s è come Google Maps, entro il 25%%', (a, b, metres, seconds) => {
    const at = (id: string) => (id === 'festa' ? festa : place(id)), r = go(at(a), at(b));
    expect(r.dist / metres).toBeGreaterThan(0.75); expect(r.dist / metres).toBeLessThan(1.25);
    expect(r.time / seconds).toBeGreaterThan(0.75); expect(r.time / seconds).toBeLessThan(1.25);
  });
});

suite('navigazione', () => {
  const route = go(festa, place('ravenna-7'));
  const drive = (r: typeof route, from = 0, noise = 4): Fix[] => {
    const f: Fix[] = [];
    for (let s = from, t = 0; s <= r.dist; s += 12, t += 1000) {
      const p = pointAt(r.coords, r.cum, s);
      f.push({ point: [p[0] + (Math.sin(t) * noise) / 79000, p[1] + (Math.cos(t * 1.7) * noise) / 111000], accuracy: 8, heading: bearingAt(r.coords, r.cum, s), speed: 12, time: t + 1 });
    }
    return f;
  };
  it('segue tutto il percorso senza perdersi e arriva', () => {
    const t = new Tracker(route); let p = t.at(0);
    for (const f of drive(route)) { const q = t.update(f); expect(q.lost).toBe(false); expect(q.along).toBeGreaterThanOrEqual(p.along - 15); p = q; }
    expect(p.left).toBeLessThan(25); expect(p.next.kind).toBe('arrive');
  });
  it('annuncia ogni manovra prima di raggiungerla', () => {
    const t = new Tracker(route), a = new Announcer(), said = new Set<number>();
    for (const f of drive(route)) { const p = t.update(f); if (a.check(p, 12)) said.add(p.next.at); }
    for (const s of route.steps.slice(1)) expect(said.has(s.at), phrase(s)).toBe(true);
  });
  it('se l’auto prende un’altra strada se ne accorge, ma non per un solo punto sbagliato', () => {
    const t = new Tracker(route), f = drive(route).slice(0, 20); f.forEach((x) => t.update(x));
    const base = f[19]!, away = (m: number, k: number): Fix => ({ ...base, point: [base.point[0] + m / 79000, base.point[1]], time: base.time + k * 1000 });
    expect(t.update(away(90, 1)).lost).toBe(false);
    expect(t.update({ ...base, time: base.time + 2000 }).lost).toBe(false);
    t.update(away(60, 3)); t.update(away(80, 4));
    expect(t.update(away(100, 5)).lost).toBe(true);
  });
});
