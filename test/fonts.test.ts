// The brand fonts (Exposure, Milling; 205TF): served from the read-only YONDR_FONTS bucket at /fonts/*, only to a
// signed-in person, only known files, never as a download (src/lib/yondr-fonts.js; handbook 13 "Brand type").
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import handler from '../src/index';
import { YONDR_FONT_FILES } from '../src/lib/yondr-fonts.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const fonts = (env as unknown as { YONDR_FONTS: R2Bucket }).YONDR_FONTS;
const SAM = 'sam.requester@overyondr.com';
const FONT = '/fonts/205tf-milling-triplex1mm-98ffbd27.woff2';
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  worker.fetch(new Request('https://requests.example' + path, { method, headers: { 'x-dev-email': SAM, ...headers } }));
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const seed = () => Promise.all(YONDR_FONT_FILES.map((f) => fonts.put(f.slice(1), new Uint8Array([119, 79, 70, 50]))));

describe('/fonts/*', () => {
  it('a signed-in person gets a brand font, same-origin and cached for good; never as an attachment', async () => {
    await seed();
    const r = await get(FONT);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('font/woff2');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(r.headers.get('content-disposition')).toBeNull();
    await r.arrayBuffer();
  });
  it('signed out: the sign-in redirect, never the font; outside Yondr: refused', async () => {
    await seed();
    const out = await handler.fetch(new Request('https://requests.example' + FONT) as any, { ...(env as any), DEV_EMAIL: undefined }, ctx);
    expect(out.status).toBe(302);
    expect(out.headers.get('location')).toMatch(/^https:\/\/auth\.overyondrdev\.com\/login/);
    expect((await get(FONT, { 'x-dev-email': 'eve@example.com' })).status).toBe(403);
  });
  it('unknown files, other methods and a missing bucket: 404 / 405', async () => {
    await seed();
    expect((await get('/fonts/205tf-milling-other.woff2')).status).toBe(404);
    expect((await get('/fonts/')).status).toBe(404);
    expect((await get(FONT, {}, 'POST')).status).toBe(405);
    const r = await handler.fetch(
      new Request('https://requests.example' + FONT, { headers: { 'x-dev-email': SAM } }) as any,
      { ...(env as any), YONDR_FONTS: undefined },
      ctx,
    );
    expect(r.status).toBe(404);
  });
  it('the app loads the shared type stylesheet first, and every font it names is one the Worker serves', async () => {
    const shell = await (await get('/')).text();
    const typeAt = shell.indexOf('<link rel="stylesheet" href="/css/yondr-type.css" />');
    expect(typeAt).toBeGreaterThan(0);
    expect(typeAt).toBeLessThan(shell.indexOf('href="/css/base.css"'));
    for (const m of shell.matchAll(/<link rel="preload" href="([^"]+)" as="font"/g)) expect(YONDR_FONT_FILES).toContain(m[1]);
    const css = await (await get('/css/yondr-type.css')).text();
    const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThanOrEqual(10);
    for (const u of urls) expect(YONDR_FONT_FILES).toContain(u);
    // Fonts are same-origin, so the CSP's font-src 'self' covers them.
    expect((await get('/')).headers.get('content-security-policy')).toContain("font-src 'self'");
  });
});
