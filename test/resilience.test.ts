// Staying up through brief hiccups (src/lib/resilience.ts): reads are retried, answers (HttpError) and writes are
// not, and what follows a saved change (timeline, audit, the bell, email, routing) never fails it. The second half
// breaks those tables in the local D1 with triggers and checks the requests still succeed.
import { exports, env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../src/lib/http';
import { quietly, retry } from '../src/lib/resilience';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const noWait = async () => {};

describe('retry (reads)', () => {
  it('retries a passing failure and succeeds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    const v = await retry(
      async () => {
        if (++calls < 3) throw new Error('D1_ERROR: internal error');
        return 'ok';
      },
      { wait: noWait },
    );
    expect(v).toBe('ok');
    expect(calls).toBe(3);
  });
  it('gives up after 3 tries, waiting a little longer each time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const waits: number[] = [];
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error('down');
        },
        { wait: async (ms) => waits.push(ms) },
      ),
    ).rejects.toThrow('down');
    expect(calls).toBe(3);
    expect(waits).toEqual([100, 400]);
  });
  it('never retries an answer (404, 403, 409…)', async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new HttpError(404, 'Not found');
        },
        { wait: noWait },
      ),
    ).rejects.toThrow('Not found');
    expect(calls).toBe(1);
  });
});

describe('quietly (side effects)', () => {
  it('turns a failure into the fallback', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(
      await quietly('x', async () => {
        throw new Error('boom');
      }),
    ).toBeUndefined();
    expect(
      await quietly(
        'x',
        async () => {
          throw new Error('boom');
        },
        [],
      ),
    ).toEqual([]);
    expect(await quietly('x', async () => 42)).toBe(42);
  });
});

const SAM = 'sam.requester@overyondr.com',
  OWNER = 'alex.owner@overyondr.com';
async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await worker.fetch(
    new Request('https://requests.example' + path, {
      method,
      headers: { 'x-dev-email': who, 'x-requested-with': 'mrp', 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  );
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}
const fail = (table: string, op: string) =>
  env.DB.exec(`CREATE TRIGGER fail_${table}_${op} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(FAIL, 'simulated D1 failure'); END`);
const heal = (table: string, op: string) => env.DB.exec(`DROP TRIGGER IF EXISTS fail_${table}_${op}`);

describe('side effects never fail a request (real Worker)', () => {
  afterEach(async () => {
    for (const [t, o] of [
      ['users', 'INSERT'],
      ['users', 'UPDATE'],
      ['events', 'INSERT'],
      ['audit', 'INSERT'],
      ['notifications', 'INSERT'],
    ])
      await heal(t, o);
  });

  it('the visit can’t be recorded: a known person is still signed in with their role', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await call(OWNER, 'GET', '/api/me')).status).toBe(200);
    await fail('users', 'INSERT');
    await fail('users', 'UPDATE');
    const me = await call(OWNER, 'GET', '/api/me');
    expect(me.status).toBe(200);
    expect(JSON.stringify(me)).toContain('admin');
  });
  it('the timeline and the bell fail: a new request is still created', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await call(SAM, 'GET', '/api/me');
    await fail('events', 'INSERT');
    await fail('notifications', 'INSERT');
    const r = await call(SAM, 'POST', '/api/requests', { type_id: 'other' });
    expect(r.status).toBe(201);
    expect(r.request.ref).toMatch(/^MR-/);
  });
  it('the audit log fails: an admin’s change still saves', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = await call(OWNER, 'GET', '/api/admin/process');
    const s = before.settings[0];
    await fail('audit', 'INSERT');
    const r = await call(OWNER, 'PUT', '/api/admin/process', { [s.key]: !s.value });
    expect(r.status).toBe(200);
    expect(r.settings.find((x: any) => x.key === s.key).value).toBe(!s.value);
  });
});
