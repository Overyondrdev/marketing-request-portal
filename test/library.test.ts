// "We already have this in the Asset Library" (src/lib/library.ts, src/api/files.ts): matched by the file's contents,
// asked as the person over the ASSET_LIBRARY binding (a stand-in here: test/fake-asset-library.ts), referenced on the
// brief instead of a copy, and never blocking an upload when the library can't answer.
import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { forwardCookie } from '../src/lib/library';
import { LIB } from './fake-asset-library';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const REQ = 'rhea.requester@overyondr.com',
  STRANGER = 'stu.stranger@overyondr.com';

async function call(
  who: string,
  method: string,
  path: string,
  body?: unknown,
  { cookie = `yondr_session=fake-${who}`, raw }: { cookie?: string | null; raw?: Uint8Array } = {},
) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      redirect: 'manual',
      headers: {
        'x-dev-email': who,
        'x-requested-with': 'mrp',
        'content-type': raw ? 'image/png' : 'application/json',
        ...(raw ? { 'content-length': String(raw.length) } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    }),
  );
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, ...((type.includes('json') ? await res.json() : {}) as any) };
}
const hex = async (b: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
const draft = async () => (await call(REQ, 'POST', '/api/requests', { type_id: 'graphic_design' })).request.ref as string;

describe('the Asset Library check', () => {
  it('forwards only the Yondr session (and, on staging, the test session)', () => {
    expect(forwardCookie('a=1; yondr_session=s; yondr_test_session=t; b=2')).toBe('yondr_session=s');
    expect(forwardCookie('a=1; yondr_session=s; yondr_test_session=t', true)).toBe('yondr_session=s; yondr_test_session=t');
    expect(forwardCookie(null)).toBe('');
  });

  it('a library match, as the person sees it: title, link and a thumbnail through this portal; no file URLs', async () => {
    const r = await call(REQ, 'POST', '/api/files/check', { sha256: LIB.visible }, { cookie: `other=1; yondr_session=fake-${REQ}` });
    expect(r.status).toBe(200);
    expect(r.matches).toEqual([]);
    expect(r.library).toEqual({
      restricted: false,
      matches: [
        {
          id: 'wmdarkgreen',
          title: 'Yondr wordmark',
          variant: 'Dark Green',
          status: 'published',
          published: true,
          current: true,
          url: 'https://assets.overyondrdev.com/a/wmdarkgreen/yondr-wordmark-dark-green',
          thumb: '/api/library/thumb/wmdarkgreen',
        },
      ],
    });
    expect(JSON.stringify(r)).not.toMatch(/download|original/);
  });

  it('restricted: "we have it", nothing else (no id, title or link reaches the browser)', async () => {
    const r = await call(REQ, 'POST', '/api/files/check', { sha256: LIB.restricted });
    expect(r.library).toEqual({ matches: [], restricted: true });
    expect(JSON.stringify(r)).not.toMatch(/draftphoto1|Unreleased/);
    // The uploader, who may see the draft, gets it as a match.
    const mine = await call(LIB.uploader, 'POST', '/api/files/check', { sha256: LIB.restricted });
    expect(mine.library.matches.map((m: any) => [m.id, m.published])).toEqual([['draftphoto1', false]]);
  });

  it('no match, no session to forward, or the library down: library is null or empty and the check still answers', async () => {
    expect((await call(REQ, 'POST', '/api/files/check', { sha256: 'c'.repeat(64) })).library).toEqual({ matches: [], restricted: false });
    const noCookie = await call(REQ, 'POST', '/api/files/check', { sha256: LIB.visible }, { cookie: null });
    expect(noCookie.status).toBe(200);
    expect(noCookie.library).toBe(null);
    const down = await call(REQ, 'POST', '/api/files/check', { sha256: LIB.broken });
    expect(down.status).toBe(200);
    expect(down.library).toBe(null);
  });

  it('by contents, not names: same name with different contents is no match; another name with the same contents is', async () => {
    const ref = await draft();
    const a = new Uint8Array([3, 1, 4, 1, 5]);
    const b = new Uint8Array([2, 7, 1, 8, 2]);
    const up = await call(REQ, 'PUT', `/api/requests/${ref}/files?kind=reference&name=chart.png&sha256=${await hex(a)}`, undefined, {
      raw: a,
    });
    expect(up.status).toBe(201);
    // "chart.png" again, other bytes: no match (the name is not even sent).
    expect((await call(REQ, 'POST', '/api/files/check', { sha256: await hex(b), name: 'chart.png' })).matches).toEqual([]);
    // The same bytes under another name: a match.
    const same = await call(REQ, 'POST', '/api/files/check', { sha256: await hex(a), name: 'renamed-final.jpg' });
    expect(same.matches.map((m: any) => m.name)).toEqual(['chart.png']);
    // The Worker checks the hash on upload (R2): a hash that isn't the bytes' fails, so nobody can claim a false match.
    const lie = await call(REQ, 'PUT', `/api/requests/${ref}/files?kind=reference&name=x.png&sha256=${await hex(b)}`, undefined, {
      raw: a,
    });
    expect(lie.status).toBe(400);
  });
});

describe('"Use the library asset"', () => {
  it('stores a reference (asset id, title, link) instead of a copy; shown to the team as a link', async () => {
    const ref = await draft();
    const r = await call(REQ, 'POST', `/api/requests/${ref}/library`, { sha256: LIB.visible, asset_id: 'wmdarkgreen', purpose: 'use' });
    expect(r.status).toBe(201);
    const f = r.files.find((x: any) => x.library_asset_id);
    expect(f).toMatchObject({
      kind: 'reference',
      name: 'Yondr wordmark · Dark Green',
      size: 0,
      library_asset_id: 'wmdarkgreen',
      library_url: 'https://assets.overyondrdev.com/a/wmdarkgreen/yondr-wordmark-dark-green',
      library_restricted: 0,
      purpose: 'use',
    });
    // Twice is once.
    expect(
      (await call(REQ, 'POST', `/api/requests/${ref}/library`, { sha256: LIB.visible })).files.filter((x: any) => x.library_asset_id),
    ).toHaveLength(1);
    // It is on the request as a link; opening it goes to the library (where the person's own access decides).
    const seen = await call(REQ, 'GET', `/api/requests/${ref}`);
    expect(seen.files.find((x: any) => x.library_asset_id)?.library_url).toBe(f.library_url);
    const open = await call(REQ, 'GET', `/api/files/${f.id}`);
    expect(open.status).toBe(302);
    expect(open.headers.get('location')).toBe(f.library_url);
    // It can be removed like any file (there is no copy to delete).
    const del = await call(REQ, 'DELETE', `/api/files/${f.id}`);
    expect(del.status).toBe(200);
    expect(del.files.filter((x: any) => x.library_asset_id)).toHaveLength(0);
  });

  it('a restricted match is stored by id only, generically; the browser never chooses what is stored', async () => {
    const ref = await draft();
    const r = await call(REQ, 'POST', `/api/requests/${ref}/library`, { sha256: LIB.restricted });
    expect(r.status).toBe(201);
    expect(r.files.find((x: any) => x.library_asset_id)).toMatchObject({
      name: 'Asset Library file',
      library_asset_id: 'draftphoto1',
      library_url: 'https://assets.overyondrdev.com/a/draftphoto1',
      library_restricted: 1,
    });
    // An asset the library didn't answer with, or a file it doesn't have: refused.
    expect((await call(REQ, 'POST', `/api/requests/${ref}/library`, { sha256: LIB.visible, asset_id: 'somethingelse' })).status).toBe(404);
    expect((await call(REQ, 'POST', `/api/requests/${ref}/library`, { sha256: 'd'.repeat(64) })).status).toBe(404);
    expect((await call(REQ, 'POST', `/api/requests/${ref}/library`, { sha256: LIB.broken })).status).toBe(503);
    // Only people working on the request.
    expect((await call(STRANGER, 'POST', `/api/requests/${ref}/library`, { sha256: LIB.visible })).status).toBe(404);
  });

  it('thumbnails come from the library as the person, sandboxed', async () => {
    const t = await call(REQ, 'GET', '/api/library/thumb/wmdarkgreen');
    expect(t.status).toBe(200);
    expect(t.headers.get('content-type')).toBe('image/svg+xml');
    expect(t.headers.get('content-security-policy')).toMatch(/sandbox/);
    expect((await call(REQ, 'GET', '/api/library/thumb/wmdarkgreen', undefined, { cookie: null })).status).toBe(404);
    expect((await call(REQ, 'GET', '/api/library/thumb/draftphoto1')).status).toBe(404);
  });
});
