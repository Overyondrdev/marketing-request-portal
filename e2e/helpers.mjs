// Shared by the end-to-end tests. Test people come from src/lib/test-people.js (fictional; staging only).
import { expect, request as pwRequest } from '@playwright/test';
import { TEST_PEOPLE } from '../src/lib/test-people.js';

export const BASE = (process.env.STAGING_URL || 'https://staging-requests.overyondrdev.com').replace(/\/+$/, '');
// Never run against the live portal: these tests empty the database they run against.
if (!/^https:\/\/staging-[\w-]+\.overyondrdev\.com$/.test(BASE)) throw new Error(`e2e: ${BASE} is not a staging host`);
export const KEY = process.env.STAGING_TEST_SESSION_KEY || '';
if (!KEY) throw new Error('e2e: set STAGING_TEST_SESSION_KEY (a staging CI key; README "Staging")');

export const P = Object.fromEntries(Object.entries(TEST_PEOPLE).map(([k, p]) => [k, p.email]));
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};

/** An API client outside any browser (setup, reset). */
export const api = () => pwRequest.newContext({ baseURL: BASE, ...proxy });

/** Sign a browser context in as a test person (sets the staging-only test session cookie). */
export async function signInAs(context, email) {
  await context.clearCookies();
  const res = await context.request.post('/__staging/test-login', { headers: { 'x-staging-key': KEY }, data: { as: email } });
  expect(res.status(), `test sign-in as ${email}`).toBe(200);
}

/** A new page signed in as this person, with the first-visit tour already dismissed. */
export async function pageAs(browser, email) {
  // Contexts made by hand don't get the config's `use` options, so pass them here.
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 900 }, ...proxy });
  await signInAs(context, email);
  await context.request.patch('/api/me', { headers: { 'x-requested-with': 'mrp' }, data: { tour_done: true } });
  return context.newPage();
}

/** YYYY-MM-DD, n days from today. */
export const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
