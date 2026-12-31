import { bearingAt, bearing, dist, pointAt, type LonLat } from './geo';
import type { Route } from './guidance';
import type { Fix } from './tracker';

export type GpsError = 'denied' | 'unavailable';

/** La posizione del telefono, dal suo ricevitore satellitare. */
export class Gps {
  last: Fix | null = null;
  private id: number | null = null;
  constructor(private onFix: (f: Fix) => void, private onError: (e: GpsError) => void) {}

  start() {
    if (this.id !== null) return;
    if (!('geolocation' in navigator)) return this.onError('unavailable');
    this.id = navigator.geolocation.watchPosition((p) => {
      const c = p.coords, point: LonLat = [c.longitude, c.latitude], prev = this.last, dt = prev ? (p.timestamp - prev.time) / 1000 : 0;
      // alcuni telefoni non danno velocità e direzione: si ricavano dallo spostamento
      const moved = prev ? dist(prev.point, point) : 0;
      const speed = c.speed ?? (prev && dt > 0.3 && dt < 10 ? moved / dt : null);
      const heading = c.heading !== null && !Number.isNaN(c.heading) ? c.heading : prev && moved > 6 ? bearing(prev.point, point) : (prev?.heading ?? null);
      this.last = { point, accuracy: c.accuracy, speed, heading, time: p.timestamp };
      this.onFix(this.last);
    }, (e) => { if (e.code === e.PERMISSION_DENIED) { this.stop(); this.onError('denied'); } else this.onError('unavailable'); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }
  stop() { if (this.id !== null) navigator.geolocation.clearWatch(this.id); this.id = null; }
}

/** Anteprima: un'auto finta che percorre l'itinerario. */
export class Preview {
  private timer = 0; private s = 0; private route: Route | null = null;
  constructor(private onFix: (f: Fix) => void, private pace = 1) {}
  drive(route: Route, at = 0) {
    this.stop(); this.route = route; this.s = at;
    this.tick(); this.timer = window.setInterval(() => this.tick(), 1000 / this.pace);
  }
  private tick() {
    const r = this.route!, v = 14;
    this.onFix({ point: pointAt(r.coords, r.cum, this.s), accuracy: 5, heading: bearingAt(r.coords, r.cum, this.s), speed: this.s >= r.dist ? 0 : v * this.pace, time: performance.now() });
    if (this.s >= r.dist) this.stop(); else this.s = Math.min(r.dist, this.s + v);
  }
  stop() { clearInterval(this.timer); }
}

/** Tiene acceso lo schermo durante la guida. */
export class Awake {
  private lock: WakeLockSentinel | null = null; private on = false;
  constructor() { document.addEventListener('visibilitychange', () => { if (this.on && document.visibilityState === 'visible') void this.take(); }); }
  private async take() { try { this.lock = await navigator.wakeLock?.request('screen'); } catch { this.lock = null; } }
  set(on: boolean) { this.on = on; if (on) void this.take(); else { void this.lock?.release(); this.lock = null; } }
}

/** Indicazioni a voce, con la voce italiana del telefono. */
export class Voice {
  constructor(public on: boolean) {}
  say(text: string, urgent = false) {
    if (!this.on || !('speechSynthesis' in window)) return;
    if (urgent) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text), v = speechSynthesis.getVoices().find((x) => x.lang.toLowerCase().startsWith('it'));
    u.lang = 'it-IT'; if (v) u.voice = v; u.rate = 1.03;
    speechSynthesis.speak(u);
  }
  stop() { if ('speechSynthesis' in window) speechSynthesis.cancel(); }
}
