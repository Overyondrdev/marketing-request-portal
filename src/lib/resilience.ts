// Staying up through brief hiccups (4 Dec 2026: a passing D1 "internal error" on the Asset Library failed sign-ins).
//   - retry():   essential READS (and idempotent upserts) are tried again briefly: 3 tries, short backoff. Never wrap
//                a write that would repeat its effect. HttpErrors (404, 403, 409…) are answers, not hiccups: no retry.
//   - quietly(): what follows a saved change (the timeline, audit, the bell, email, Slack, routing) never fails the
//                request: the error is logged and the change stands. Otherwise people see an error, try again and
//                act twice.

import { HttpError } from './http';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function retry<T>(
  fn: () => Promise<T>,
  {
    tries = 3,
    base = 100,
    wait = sleep,
    label = 'read',
  }: { tries?: number; base?: number; wait?: (ms: number) => Promise<unknown>; label?: string } = {},
): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError || i >= tries) throw e;
      console.warn(`${label} failed (try ${i} of ${tries}); retrying`, String((e as Error)?.message || e));
      await wait(base * i * i);
    }
  }
}

export async function quietly<T, F = undefined>(label: string, fn: () => Promise<T>, fallback?: F): Promise<T | F> {
  try {
    return await fn();
  } catch (e) {
    console.error(`${label} failed; carrying on`, String((e as Error)?.message || e));
    return fallback as F;
  }
}
