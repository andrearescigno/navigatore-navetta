// Il sito contiene nomi e indirizzi di casa: senza la password non esce nessun file,
// tranne le icone e il manifest, che non dicono nulla dei passeggeri.
interface Env { ASSETS: { fetch(r: Request): Promise<Response> }; APP_PASSWORD?: string }

const COOKIE = 'navetta', DAYS = 30, MIN = 8;
const OPEN = /^\/(manifest\.webmanifest|robots\.txt|icons\/[\w-]+\.png)$/;
const enc = new TextEncoder();

async function hmac(password: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Confronto a tempo costante: le due stringhe sono impronte della stessa lunghezza. */
const same = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % b.length || 0); return d === 0; };

async function signedIn(req: Request, password: string): Promise<boolean> {
  const [until, sig] = (new RegExp(`(?:^|;\\s*)${COOKIE}=([\\d]+\\.[0-9a-f]{64})`).exec(req.headers.get('cookie') ?? '')?.[1] ?? '').split('.');
  return !!until && !!sig && Number(until) > Date.now() && same(sig, await hmac(password, `sessione:${until}`));
}

const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY' };
const page = (status: number, body: string) => new Response(`<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Navigatore Navetta</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/icon-180.png"><style>
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-content:center;padding:24px;background:#1d2430;color:#e9edf3;font:17px/1.45 Roboto,system-ui,sans-serif}
main{width:min(360px,calc(100vw - 48px))}img{width:72px;border-radius:18px}h1{font-size:28px;line-height:1.15;margin:20px 0 8px}p{margin:0 0 20px;color:#a6b0bf}.err{color:#ffb3ad}
input,button{width:100%;min-height:54px;border-radius:27px;border:0;font:inherit;font-size:18px;padding:0 22px}input{background:#29313e;color:#fff;margin-bottom:12px}button{background:#a9c7ff;color:#0a2a66;font-weight:700}
:focus-visible{outline:3px solid #a9c7ff;outline-offset:2px}</style></head><body><main><img src="/icons/icon-192.png" alt="">${body}</main></body></html>`,
  { status, headers: { ...SAFE, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; manifest-src 'self'; form-action 'self'; base-uri 'none'" } });
const login = (status: number, error = '') => page(status, `<h1>Navigatore Navetta</h1><p${error ? ' class="err" role="alert"' : ''}>${error || 'Inserisci la password. Su questo telefono non te la chiedo più per 30 giorni.'}</p>
<form method="post" action="/entra"><input type="password" name="password" aria-label="Password" autocomplete="current-password" required autofocus><button>Entra</button></form>`);

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url), password = env.APP_PASSWORD ?? '';
    if (OPEN.test(url.pathname)) return env.ASSETS.fetch(req);
    if (password.length < MIN) return page(503, `<h1>Manca la password</h1><p>Nel pannello Cloudflare apri questo Worker, poi Settings, Variables and Secrets, e aggiungi il secret APP_PASSWORD con almeno ${MIN} caratteri.</p>`);
    if (url.pathname === '/entra') {
      if (req.method !== 'POST') return Response.redirect(new URL('/', url).href, 303);
      const given = (await req.formData().catch(() => null))?.get('password');
      if (typeof given !== 'string' || !same(await hmac(password, `p:${given}`), await hmac(password, `p:${password}`))) {
        await new Promise((r) => setTimeout(r, 1000)); // rallenta chi prova a indovinare
        return login(401, 'Password sbagliata. Riprova.');
      }
      const until = Date.now() + DAYS * 86400e3;
      return new Response(null, { status: 303, headers: { ...SAFE, location: '/', 'cache-control': 'no-store', 'set-cookie': `${COOKIE}=${until}.${await hmac(password, `sessione:${until}`)}; Path=/; Max-Age=${DAYS * 86400}; HttpOnly; Secure; SameSite=Lax` } });
    }
    if (!(await signedIn(req, password))) return login(401);
    const res = await env.ASSETS.fetch(req), out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SAFE)) out.headers.set(k, v);
    out.headers.set('cache-control', url.pathname.startsWith('/assets/') ? 'private, max-age=31536000, immutable' : 'private, no-cache');
    out.headers.set('permissions-policy', 'geolocation=(self), screen-wake-lock=(self), camera=(), microphone=()');
    return out;
  },
};
