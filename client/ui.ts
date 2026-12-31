import type { Step } from './guidance';

type Child = Node | string | null | undefined | false;
/** Crea un elemento: i testi passano sempre come testo, mai come HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') e.className = String(v);
    else e.setAttribute(k, String(v));
  }
  e.append(...kids.filter((x): x is Node | string => !!x));
  return e;
}

const svg = (body: string, box = '0 0 24 24') => { const t = document.createElement('template'); t.innerHTML = `<svg viewBox="${box}" aria-hidden="true">${body}</svg>`; return t.content.firstChild as SVGSVGElement; };

const ICONS = {
  nav: '<path d="M12 2 4 21l8-4 8 4z"/>', play: '<path d="M8 5v14l11-7z"/>', close: '<path d="M6 6l12 12M18 6 6 18"/>', back: '<path d="M15 5l-7 7 7 7"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>', down: '<path d="M6 9l6 6 6-6"/>',
  sound: '<path d="M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>', mute: '<path d="M4 9v6h4l5 4V5L8 9zM17 9.5l5 5M22 9.5l-5 5"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>', sun: '<path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M5 5l1.7 1.7M17.3 17.3 19 19M19 5l-1.7 1.7M6.7 17.3 5 19"/>',
  here: '<path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM12 2v4M12 18v4M2 12h4M18 12h4"/>', route: '<path d="M6 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8.5 18.5H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5"/>',
} as const;
export const icon = (k: keyof typeof ICONS) => svg(ICONS[k]);

const S = 'fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"', FAINT = `${S} opacity=".38"`;
const flip = (left: boolean, s: string) => (left ? `<g transform="translate(48 0) scale(-1 1)">${s}</g>` : s);

/** Il disegno della manovra, con la rotonda orientata secondo l'uscita vera. */
export function turnIcon(s: Step): SVGSVGElement {
  if (s.kind === 'arrive') return svg('<path fill="currentColor" d="M24 45S9 29 9 18.5a15 15 0 0 1 30 0C39 29 24 45 24 45z"/><circle cx="24" cy="18.5" r="5.5" fill="var(--banner)"/>', '0 0 48 48');
  if (s.kind === 'roundabout') {
    const R = 11, cx = 24, cy = 22, at = (deg: number, r: number) => [cx + r * Math.sin((deg * Math.PI) / 180), cy - r * Math.cos((deg * Math.PI) / 180)] as const;
    const to = s.angle > 150 ? s.angle - 360 : s.angle, pts: string[] = [];
    for (let a = 180; a > to; a -= 8) pts.push(at(a, R).map((v) => v.toFixed(1)).join(' '));
    const [ex, ey] = at(to, 20.5), [ix, iy] = at(to, R), tip = (d: number) => { const r = ((to + d) * Math.PI) / 180; return `${(ex - 7.5 * Math.sin(r)).toFixed(1)} ${(ey + 7.5 * Math.cos(r)).toFixed(1)}`; };
    return svg(`<circle cx="${cx}" cy="${cy}" r="${R}" ${FAINT.replace('5.5', '4')}/><path ${S.replace('5.5', '4.5')} d="M24 45V33 L${pts.join(' L')} L${ix.toFixed(1)} ${iy.toFixed(1)} L${ex.toFixed(1)} ${ey.toFixed(1)} M${tip(42)} L${ex.toFixed(1)} ${ey.toFixed(1)} L${tip(-42)}"/>
      <text x="24" y="26.5" text-anchor="middle" font-size="12.5" font-weight="700" fill="currentColor">${s.exit}</text>`, '0 0 48 48');
  }
  const left = s.turn.includes('left');
  const d: Record<string, string> = {
    straight: `<path ${S} d="M24 43V7M12 19 24 7l12 12"/>`, side: `<path ${S} d="M13 43V25a8 8 0 0 1 8-8h18M29 7l10 10-10 10"/>`, slight: `<path ${S} d="M17 43V28L34 11M20 10h15v15"/>`,
    sharp: `<path ${S} d="M13 43V9l22 22M36 16v16H20"/>`, keep: `<path ${FAINT} d="M20 28 8 10"/><path ${S} d="M20 43V28L35 9M22 9h14v14"/>`, uturn: `<path ${S} d="M35 43V19a10.5 10.5 0 0 0-21 0v17M4 27l10 10 10-10"/>`,
  };
  const k = s.kind === 'depart' || s.turn === 'straight' ? 'straight' : s.turn === 'uturn' ? 'uturn' : s.turn.startsWith('keep') ? 'keep' : s.turn.startsWith('slight') ? 'slight' : s.turn.startsWith('sharp') ? 'sharp' : 'side';
  return svg(flip(left && k !== 'uturn', d[k]!), '0 0 48 48');
}

export const puck = () => svg('<circle cx="27" cy="27" r="25" fill="#fff"/><circle cx="27" cy="27" r="21.5" fill="#2f7bff"/><path fill="#fff" d="M27 11 15 39l12-6 12 6z"/>', '0 0 54 54');

let timer = 0;
export function toast(text: string, ms = 3500) {
  const t = document.getElementById('toast')!; t.textContent = text; t.classList.add('on');
  clearTimeout(timer); timer = window.setTimeout(() => t.classList.remove('on'), ms);
}

/** Valori salvati solo sul telefono; se lo spazio non c'è l'app va avanti lo stesso. */
export const store = {
  get<T>(k: string, fallback: T): T { try { return (JSON.parse(localStorage.getItem(`navetta.${k}`) ?? 'null') as T) ?? fallback; } catch { return fallback; } },
  set(k: string, v: unknown) { try { if (v === null) localStorage.removeItem(`navetta.${k}`); else localStorage.setItem(`navetta.${k}`, JSON.stringify(v)); } catch { /* spazio non disponibile */ } },
};
