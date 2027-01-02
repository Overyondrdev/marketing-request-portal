// Org chart rows from job titles (public/js/shared/ranks.js; owner, 2 Jan 2027): people sit on their title's row.
import { describe, expect, it } from 'vitest';
import { RANKS, rankOf } from '../public/js/shared/ranks.js';

describe('rankOf', () => {
  it('puts titles on their seniority row', () => {
    const row = (t: string) => RANKS[rankOf(t)];
    expect(row('CEO')).toBe('C-suite');
    expect(row('President')).toBe('C-suite');
    expect(row('Chief Insights Officer')).toBe('C-suite');
    expect(row('SVP, Education')).toBe('SVP / EVP');
    expect(row('EVP, Operations')).toBe('SVP / EVP');
    expect(row('Executive Advisor')).toBe('SVP / EVP');
    expect(row('VP, International Education')).toBe('VP');
    expect(row('VP of Brand')).toBe('VP');
    expect(row('Vice President, Sales')).toBe('VP');
    expect(row('Senior Vice President, Finance')).toBe('SVP / EVP');
    expect(row('Director of Sales Enablement')).toBe('Director');
    expect(row('Product Manager, Sr Director')).toBe('Director');
    expect(row('Head of Show Operations')).toBe('Director');
    expect(row('Sales Manager, Central')).toBe('Manager');
    expect(row('Senior Manager, Demand Generation')).toBe('Sr Manager');
    expect(row('Sr. Manager, Supply Chain & Logistics')).toBe('Sr Manager');
    expect(row('Sr Accounting Manager')).toBe('Sr Manager');
    expect(row('Senior Product Marketing Manager')).toBe('Sr Manager');
    expect(row('Manager, Commercial')).toBe('Manager');
    expect(row('Sr Account Executive')).toBe('Team');
    expect(row('Logistics Lead')).toBe('Manager');
    expect(row('Account Executive')).toBe('Team');
    expect(row('Sr Account Executive')).toBe('Team');
    expect(row('Marketing Coordinator')).toBe('Team');
    expect(row('Full Stack Engineer')).toBe('Team');
    expect(row('')).toBe('Team');
  });
});
