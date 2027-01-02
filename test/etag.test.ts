// Revalidation answers 304 also for the weak ETag Cloudflare hands out when it compresses a response (W/"…"):
// platform sweep, 2 Jan 2027.
import { describe, expect, it } from 'vitest';
import { etagMatches } from '../src/lib/static';

describe('etagMatches', () => {
  it('matches strong, weak (Cloudflare compressed it), lists and *', () => {
    expect(etagMatches('"abc"', '"abc"')).toBe(true);
    expect(etagMatches('W/"abc"', '"abc"')).toBe(true);
    expect(etagMatches('"x", W/"abc"', '"abc"')).toBe(true);
    expect(etagMatches('*', '"abc"')).toBe(true);
    expect(etagMatches('W/"abd"', '"abc"')).toBe(false);
    expect(etagMatches(null, '"abc"')).toBe(false);
  });
});
