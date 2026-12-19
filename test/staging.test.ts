// The staging twin's safety rules: production can never accept a test sign-in, staging tools are 404 in production,
// staging never sends email, and the config check catches staging settings leaking into production.
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { identify } from '../src/lib/access';
import { notify } from '../src/lib/notify';
import { flushEmailQueue } from '../src/lib/email-queue';
import { mintTestSession, STAGING_FEEDBACK, stagingRoute, stagingTestUser, TEST_COOKIE, withRibbon } from '../src/lib/staging';
import { secure } from '../src/lib/http';
import { parseJsonc, roleBarProblems, stagingProblems } from '../scripts/staging-rules.mjs';
// @ts-expect-error vite raw import
import wranglerText from '../wrangler.jsonc?raw';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const SAM = 'sam.requester@overyondr.com';

async function testKeys() {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const pub = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const priv = (await crypto.subtle.exportKey('jwk', kp.privateKey)) as JsonWebKey;
  return {
    STAGING_TEST_JWK: JSON.stringify({ kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid: 'staging-test' }),
    STAGING_TEST_PRIVATE_JWK: JSON.stringify({ kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d }),
  };
}
const withCookie = (name: string, token: string) => new Request('https://x/', { headers: { cookie: `${name}=${token}` } });
const base = { ALLOWED_EMAIL_DOMAINS: 'overyondr.com', YONDR_AUTH_PUBLIC_JWK: '' } as unknown as Env;

describe('staging test sign-in', () => {
  it('works on staging for a test person', async () => {
    const stg = { ...base, STAGING: '1', ...(await testKeys()) } as Env;
    const token = await mintTestSession(stg, SAM);
    expect(await stagingTestUser(withCookie(TEST_COOKIE, token), stg)).toEqual({ email: SAM });
    expect(await identify(withCookie(TEST_COOKIE, token), stg as any)).toEqual({ email: SAM });
  });

  it('is never accepted without STAGING = "1" (production), even with the right key', async () => {
    const keys = await testKeys();
    const token = await mintTestSession({ ...base, STAGING: '1', ...keys } as Env, SAM);
    const prod = { ...base, ...keys } as Env; // no STAGING
    expect(await stagingTestUser(withCookie(TEST_COOKIE, token), prod)).toBeNull();
    expect(await identify(withCookie(TEST_COOKIE, token), prod as any)).toEqual({ error: 'unauthenticated' });
    // Nor as the real session cookie, against the real key.
    expect(
      await identify(withCookie('yondr_session', token), {
        ...prod,
        YONDR_AUTH_PUBLIC_JWK: keys.STAGING_TEST_JWK.replace('staging-test', 'real'),
      } as any),
    ).toEqual({
      error: 'unauthenticated',
    });
  });

  it('refuses tokens signed with another key, and people who are not test people', async () => {
    const stg = { ...base, STAGING: '1', ...(await testKeys()) } as Env;
    const other = { ...stg, ...(await testKeys()) } as Env;
    expect(await stagingTestUser(withCookie(TEST_COOKIE, await mintTestSession(other, SAM)), stg)).toBeNull();
    expect(await stagingTestUser(withCookie(TEST_COOKIE, await mintTestSession(stg, 'real.person@overyondr.com')), stg)).toBeNull();
  });

  it('cannot mint a test session outside staging', async () => {
    await expect(mintTestSession({ ...base, ...(await testKeys()) } as Env, SAM)).rejects.toThrow();
  });
});

describe('staging tools in production', () => {
  it('every /__staging path is a 404 in production', async () => {
    for (const [method, path] of [
      ['GET', '/__staging/'],
      ['GET', '/__staging/outbox'],
      ['POST', '/__staging/reset'],
      ['POST', '/__staging/test-login'],
    ]) {
      const res = await worker.fetch(new Request('https://requests.example' + path, { method, headers: { 'x-dev-email': SAM } }));
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(
      (
        await stagingRoute(
          new Request('https://x/__staging/reset', { method: 'POST' }),
          env as Env,
          new URL('https://x/__staging/reset'),
          SAM,
        )
      ).status,
    ).toBe(404);
  });

  it('production pages have no staging ribbon, and load the live feedback tool', async () => {
    const res = await worker.fetch(new Request('https://requests.example/', { headers: { 'x-dev-email': SAM } }));
    const html = await res.text();
    expect(html).not.toContain('aria-label="Staging"');
    expect(html).toContain('https://feedback.overyondrdev.com/widget.js');
    expect(res.headers.get('content-security-policy')).toContain(
      "script-src 'self' https://auth.overyondrdev.com https://feedback.overyondrdev.com;",
    );
    expect(res.headers.get('content-security-policy')).not.toContain('staging-feedback');
    expect(res.headers.get('cache-control') || '').not.toContain('no-transform');
  });

  it("staging pages load the feedback tool's staging twin (allowed by the CSP) and are sent no-transform", async () => {
    const res = secure(
      await withRibbon(
        new Response(
          '<!doctype html><html><head><title>X</title><script src="https://feedback.overyondrdev.com/widget.js" data-project="requests" defer></script></head><body></body></html>',
          { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } },
        ),
      ),
      true,
      STAGING_FEEDBACK,
    );
    const html = await res.text();
    expect(html).toContain('https://staging-feedback.overyondrdev.com/widget.js');
    expect(html).not.toContain('https://feedback.overyondrdev.com/widget.js');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain('https://staging-feedback.overyondrdev.com');
    expect(csp).not.toMatch(/https:\/\/feedback\.overyondrdev\.com/);
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
  });
});

describe('staging email', () => {
  it('goes to the Outbox and never to Resend or Slack', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockClear();
    const stg = {
      ...(env as Env),
      STAGING: '1',
      EMAIL_ENABLED: 'on',
      RESEND_API_KEY: 're_test_key',
      SLACK_WEBHOOK_URL: 'https://example.invalid/hook',
    } as Env;
    await notify(stg, undefined, ['morgan.manager@overyondr.com'], {
      kind: 'approval_requested',
      actor: SAM,
      request: { id: 0, ref: 'MR-9999', title: 'Outbox test' },
      text: 'Sam needs your approval.',
      actionNeeded: true,
      slack: true,
    });
    // It waits in the email queue (README "Emails"); sending it writes to the Outbox.
    await flushEmailQueue(stg, { force: true });
    expect(fetchSpy).not.toHaveBeenCalled();
    const row = await env.DB.prepare("SELECT to_email, subject FROM staging_outbox WHERE subject LIKE 'MR-9999%'").first<any>();
    expect(row).toEqual({ to_email: 'morgan.manager@overyondr.com', subject: 'MR-9999: Outbox test' });
  });
});

describe('scripts/check-staging.mjs', () => {
  const cfg = parseJsonc(wranglerText);
  it('passes for the committed wrangler.jsonc', () => {
    expect(stagingProblems(cfg)).toEqual([]);
  });
  it('fails if production gets a staging setting, or staging shares production resources', () => {
    const leak = structuredClone(cfg);
    leak.vars.STAGING = '1';
    leak.vars.STAGING_TEST_JWK = cfg.env.staging.vars.STAGING_TEST_JWK;
    expect(stagingProblems(leak).join('\n')).toMatch(/production vars must not contain STAGING\b[\s\S]*STAGING_TEST_JWK/);
    const shared = structuredClone(cfg);
    shared.env.staging.d1_databases = cfg.d1_databases;
    shared.env.staging.routes = cfg.routes;
    shared.env.staging.vars.EMAIL_ENABLED = 'on';
    expect(stagingProblems(shared).length).toBeGreaterThanOrEqual(3);
  });
  it("staging binds the Asset Library's and Yondr Tasks' staging twins, production the live ones, never crossed", () => {
    expect(cfg.services).toEqual([
      { binding: 'ASSET_LIBRARY', service: 'yondr-asset-library' },
      { binding: 'TASKS', service: 'yondr-tasks', entrypoint: 'RequestsLink' },
    ]);
    expect(cfg.env.staging.services).toEqual([
      { binding: 'ASSET_LIBRARY', service: 'yondr-asset-library-staging' },
      { binding: 'TASKS', service: 'yondr-tasks-staging', entrypoint: 'RequestsLink' },
    ]);
    const crossed = structuredClone(cfg);
    crossed.env.staging.services = cfg.services;
    expect(stagingProblems(crossed).join('\n')).toMatch(/must not bind the production Worker yondr-asset-library/);
    const wrong = structuredClone(cfg);
    wrong.services = cfg.env.staging.services;
    expect(stagingProblems(wrong).join('\n')).toMatch(/production must not bind the staging Worker/);
  });
});

describe('the owner’s role bar (staging only)', () => {
  it('does not exist in production: every path is a 404 and pages never load it', async () => {
    for (const [method, path] of [
      ['GET', '/__staging/rolebar.js'],
      ['GET', '/__staging/roles.json'],
      ['GET', '/__staging/flows'],
      ['POST', '/__staging/act'],
      ['POST', '/__staging/go'],
      ['POST', '/__staging/reset-demo'],
    ]) {
      const res = await worker.fetch(
        new Request('https://requests.example' + path, {
          method,
          headers: { 'x-dev-email': 'alex.owner@overyondr.com', 'x-requested-with': 'mrp' },
        }),
      );
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await res.text()).not.toContain('stg-rolebar');
    }
    const html = await (await worker.fetch(new Request('https://requests.example/', { headers: { 'x-dev-email': SAM } }))).text();
    expect(html).not.toContain('rolebar');
    const app = await (await worker.fetch(new Request('https://requests.example/js/app.js', { headers: { 'x-dev-email': SAM } }))).text();
    expect(app).not.toContain('rolebar');
  });

  it('on staging, only owners get it: others are told no, and only owners may switch roles', async () => {
    const stg = { ...(env as Env), STAGING: '1', OWNER_EMAILS: 'alex.owner@overyondr.com', ...(await testKeys()) } as Env;
    const u = new URL('https://x/__staging/roles.json');
    const asSam = withCookie(TEST_COOKIE, await mintTestSession(stg, SAM));
    const roles = await stagingRoute(new Request(u, { headers: asSam.headers }), stg, u, SAM);
    expect(await roles.json()).toEqual({ owner: false });
    const act = new URL('https://x/__staging/act');
    const refused = await stagingRoute(
      new Request(act, {
        method: 'POST',
        headers: {
          cookie: asSam.headers.get('cookie')!,
          origin: 'https://x',
          'x-requested-with': 'mrp',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ role: 'worker' }),
      }),
      stg,
      act,
      SAM,
    );
    expect(refused.status).toBe(403);
    const script = await stagingRoute(
      new Request('https://x/__staging/rolebar.js', { headers: asSam.headers }),
      stg,
      new URL('https://x/__staging/rolebar.js'),
      SAM,
    );
    expect(await script.text()).toContain('stg-rolebar');
  });

  it('the config check catches the bar leaking into the app bundle or losing its staging guards', () => {
    const ok = {
      publicFiles: { 'public/js/app.js': 'nothing here' },
      indexTs: 'secure(isStaging(env) ? await withRibbon(res) : res, html)',
      stagingTs: '',
    };
    expect(
      roleBarProblems({
        ...ok,
        stagingTs:
          "export async function stagingRoute() { if (!isStaging(env)) return new Response('Not found', { status: 404 });}\nexport async function ageRequest() { if (!isStaging(env)) return false; }",
      }),
    ).toEqual([]);
    expect(roleBarProblems({ ...ok, publicFiles: { 'public/js/app.js': "import('/__staging/rolebar.js')" } }).join('\n')).toMatch(
      /public\/js\/app\.js mentions "rolebar"/,
    );
    expect(roleBarProblems({ ...ok, indexTs: 'withRibbon(res)' }).join('\n')).toMatch(/withRibbon\(\) only when isStaging/);
  });
});
