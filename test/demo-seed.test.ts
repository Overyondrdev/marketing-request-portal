// The demo seed (staging's "Reset the demo", npm run seed:local) runs end to end through the real API: every sample is valid.
import { exports } from 'cloudflare:workers';
import { it, expect, vi } from 'vitest';
import { seedDemo } from '../src/lib/demo-seed.js';
const worker = (exports as any).default;
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) =>
  String(input instanceof Request ? input.url : input).startsWith('https://api.resend.com/')
    ? Response.json({ data: [{ id: 't' }] })
    : realFetch(input, init),
);
it('seeds', async () => {
  const call = async (who: string, method: string, path: string, body?: any, file?: any) => {
    const res = await worker.fetch(
      new Request('https://requests.example' + path, {
        method,
        headers: {
          'x-dev-email': who,
          'x-requested-with': 'mrp',
          'content-type': file ? file.type : 'application/json',
          ...(file ? { 'content-length': String(file.data.length) } : {}),
        },
        body: file ? file.data : body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${who} ${method} ${path}: ${res.status} ${JSON.stringify(d)}`);
    return d;
  };
  const d = await seedDemo({ call });
  expect(d.count).toBeGreaterThan(5);
}, 120000);
