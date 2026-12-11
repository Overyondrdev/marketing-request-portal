#!/usr/bin/env node
// Fill a portal with sample people and requests in every state, through the real API. Fictional people only.
//
// Local (needs `npm run dev` with DEV_EMAIL set in .dev.vars; local only, never in production):
//   npm run seed:local                 # http://localhost:8787
//   BASE=http://localhost:8788 npm run seed:local
//
// Staging (https://staging-requests.overyondrdev.com): EMPTIES the staging portal first, then seeds it. Signs in as each
// test person with the staging test sign-in, which needs a CI key (see README "Staging"):
//   STAGING_TEST_SESSION_KEY=... npm run seed:staging
// It refuses any other host, so it can never touch the live portal.
import { TEST_PEOPLE } from '../src/lib/test-people.js';
import { seedDemo } from '../src/lib/demo-seed.js';

const STAGING = process.argv.includes('--staging');
const BASE = process.env.BASE || (STAGING ? 'https://staging-requests.overyondrdev.com' : 'http://localhost:8787');
if (STAGING && !/^https:\/\/staging-[\w-]+\.overyondrdev\.com$|^http:\/\/localhost:\d+$/.test(BASE)) {
  console.error(`seed: --staging only runs against a staging host, not ${BASE}`);
  process.exit(1);
}
const KEY = process.env.STAGING_TEST_SESSION_KEY || '';
if (STAGING && !KEY) {
  console.error('seed: set STAGING_TEST_SESSION_KEY (a staging CI key) to seed staging');
  process.exit(1);
}
const P = Object.fromEntries(Object.entries(TEST_PEOPLE).map(([k, p]) => [k, p.email]));

// Staging: one test session cookie per person.
const cookies = new Map();
async function cookieFor(who) {
  if (!cookies.has(who)) {
    const res = await fetch(BASE + '/__staging/test-login', {
      method: 'POST',
      headers: { 'x-staging-key': KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ as: who }),
    });
    if (!res.ok) throw new Error(`test sign-in as ${who}: ${res.status} ${await res.text()}`);
    cookies.set(who, res.headers.get('set-cookie').split(';')[0]);
  }
  return cookies.get(who);
}

/** Staging: empty the portal and recreate the test people (POST /__staging/reset). */
export async function resetStaging() {
  // { demo: true }: the database holds the demo now (not the end-to-end tests' data), so Yondr Tasks' twin puts these
  // requests' projects in its demo (src/lib/staging.ts tasksScope).
  const res = await fetch(BASE + '/__staging/reset', {
    method: 'POST',
    headers: { 'x-staging-key': KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ demo: true }),
  });
  if (!res.ok) throw new Error(`reset: ${res.status} ${await res.text()}`);
}

async function call(who, method, path, body, file) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(STAGING ? { cookie: await cookieFor(who) } : { 'x-dev-email': who }),
      'x-requested-with': 'mrp',
      'content-type': file ? file.type : 'application/json',
    },
    body: file ? file.data : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} as ${who}: ${res.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}
if (STAGING) {
  await resetStaging();
  console.log(`Emptied ${BASE} and recreated the test people.`);
}
const age = STAGING
  ? async (ref, b) => {
      const res = await fetch(BASE + '/__staging/age', {
        method: 'POST',
        headers: { 'x-staging-key': KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ ref, ...b }),
      });
      if (!res.ok) throw new Error(`age ${ref}: ${res.status}`);
    }
  : null;
const { count } = await seedDemo({ call, age, log: (m) => console.log(m) });
if (STAGING) {
  // Yondr Tasks' twin: keep the projects of these requests, drop the ones from earlier seeds.
  const res = await fetch(BASE + '/__staging/tasks-sync', { method: 'POST', headers: { 'x-staging-key': KEY } });
  console.log(`Yondr Tasks demo: ${res.ok ? JSON.stringify(await res.json()) : `not synced (${res.status})`}`);
}
console.log(
  `\nSeeded ${count} requests. ${STAGING ? 'Sign in on staging as' : 'Try X-Dev-Email (or DEV_EMAIL) as'} any of:\n  ${Object.values(P).join('\n  ')}`,
);
