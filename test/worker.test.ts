import { describe, expect, it } from 'vitest';
import worker from '../src/index';

const env = (APP_PASSWORD?: string) => ({ APP_PASSWORD, ASSETS: { fetch: async (r: Request) => new Response(`file ${new URL(r.url).pathname}`) } });
const get = (path: string, pass: string | undefined, cookie = '') => worker.fetch(new Request(`https://x.test${path}`, { headers: { cookie } }), env(pass));
const enter = (given: string, pass = 'capodanno-2027') => worker.fetch(new Request('https://x.test/entra', { method: 'POST', body: new URLSearchParams({ password: given }) }), env(pass));
const FILES = ['/', '/index.html', '/assets/index-abc.js', '/data/map.json', '/sw.js', '/icons/../data/map.json', '//data/map.json', '/data/icons/a.png'];

describe('accesso', () => {
  it('senza password non esce nessun file dell’app', async () => {
    for (const p of FILES) { const r = await get(p, 'capodanno-2027'); expect(r.status, p).toBe(401); expect(await r.text(), p).not.toContain('file /'); }
  });
  it('se la password non è impostata, o è corta, resta tutto chiuso', async () => {
    for (const pass of [undefined, '', 'corta']) for (const p of FILES) expect((await get(p, pass)).status).toBe(503);
  });
  it('icone e manifest sono pubblici', async () => {
    for (const p of ['/manifest.webmanifest', '/icons/icon-192.png']) expect((await get(p, undefined)).status).toBe(200);
  });
  it('con la password giusta si entra e si resta dentro', async () => {
    const r = await enter('capodanno-2027'); expect(r.status).toBe(303);
    const set = r.headers.get('set-cookie')!; expect(set).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    expect(await (await get('/data/map.json', 'capodanno-2027', set.split(';')[0]!)).text()).toBe('file /data/map.json');
  });
  it('rifiuta password sbagliate, cookie falsi, scaduti o di una password cambiata', async () => {
    expect((await enter('sbagliata')).status).toBe(401);
    const good = (await enter('capodanno-2027')).headers.get('set-cookie')!.split(';')[0]!;
    const longer = good.replace(/=(\d+)\./, (_, t: string) => `=${Number(t) + 1e9}.`), forged = `navetta=${Date.now() + 1e9}.${'0'.repeat(64)}`;
    for (const c of [longer, forged, 'navetta=', good.slice(0, -1)]) expect((await get('/', 'capodanno-2027', c)).status, c).toBe(401);
    expect((await get('/', 'un-altra-password', good)).status).toBe(401);
  });
});
