// How many to print or order (owner, Dec 2026): a whole number, or "Unknown / not sure yet". Older answers written as
// text still show, drafts are tidied when they open, and the request shows "1,500" or "Unknown".
import { exports } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import {
  TYPES,
  TYPE_BY_ID,
  QTY_UNKNOWN,
  QTY_MAX,
  visibleFields,
  validateBrief,
  fieldError,
  formatAnswer,
  migrateBrief,
  cleanBrief,
  readQuantity,
  normalizeQuantity,
} from '../public/js/shared/catalog.js';

const worker = (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default;
const REQ = 'quinn.quantity@overyondr.com',
  MGR = 'mo.manager@overyondr.com',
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
const realFetch = globalThis.fetch;
vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input instanceof Request ? input.url : input).startsWith('https://api.resend.com/')
    ? Response.json({ data: [{ id: 'test' }] })
    : realFetch(input as any, init),
);
const due = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
const field = (t: string, id: string): any => TYPE_BY_ID[t].fields.find((f: any) => f.id === id);

describe('print and order quantities', () => {
  it('asks every print or order amount as a number-or-Unknown, with one helpful line', () => {
    const qty = TYPES.flatMap((t: any) => t.fields.filter((f: any) => f.type === 'quantity').map((f: any) => `${t.id}.${f.id}`));
    expect(qty.sort()).toEqual(
      [
        'collateral.print_qty',
        'print_signage.print_qty',
        'sales_kit.print_qty',
        'swag.swag_qty',
        'trade_show.handout_qty',
        'trade_show.swag_qty',
      ].sort(),
    );
    for (const id of qty) {
      const [t, f] = id.split('.');
      expect(field(t, f)).toMatchObject({ min: 1, max: QTY_MAX });
      expect(field(t, f).help).toMatch(/Unknown.*help you estimate/);
      expect(field(t, f).options).toBeUndefined(); // no fixed choices
    }
    // The size breakdown is words, and optional now that "how many" is its own question.
    expect(field('print_signage', 'quantities')).toMatchObject({ type: 'textarea' });
    expect(field('print_signage', 'quantities').required).toBeFalsy();
    expect(field('print_signage', 'print_qty').required).toBe(true);
    expect(field('swag', 'swag_qty').required).toBe(true);
  });

  it('reads numbers, numbers written as text and "not sure"', () => {
    expect(readQuantity(250)).toEqual({ unknown: false, n: 250 });
    expect(readQuantity('1,500')).toEqual({ unknown: false, n: 1500 });
    expect(readQuantity('2 000 copies')).toEqual({ unknown: false, n: 2000 });
    expect(readQuantity(QTY_UNKNOWN).unknown).toBe(true);
    expect(readQuantity('Not sure yet').unknown).toBe(true);
    expect(readQuantity('TBD').unknown).toBe(true);
    expect(readQuantity('500–1000')).toEqual({ unknown: false, n: null });
    expect(readQuantity(2.5).n).toBeNull();
  });

  it('needs a whole number or Unknown where it is required', () => {
    const f = field('collateral', 'print_qty');
    expect(fieldError(f, undefined)).toBe('This one is needed.');
    expect(fieldError(f, QTY_UNKNOWN)).toBe('');
    expect(fieldError(f, 1500)).toBe('');
    expect(fieldError(f, '1,500')).toBe('');
    expect(fieldError(f, 0)).toMatch(/At least 1/);
    expect(fieldError(f, 2.5)).toMatch(/whole number/);
    expect(fieldError(f, QTY_MAX + 1)).toMatch(/At most 1,000,000/);
    expect(fieldError(f, '500–1000')).toMatch(/whole number, or choose Unknown/);
    // Optional where it was optional: an empty answer is fine.
    expect(fieldError(field('trade_show', 'handout_qty'), undefined)).toBe('');
    const errs = validateBrief(TYPE_BY_ID.collateral, { usage: ['Printed'] });
    expect(errs.print_qty).toBe('This one is needed.');
    expect(validateBrief(TYPE_BY_ID.collateral, { usage: ['Printed'], print_qty: QTY_UNKNOWN }).print_qty).toBeUndefined();
  });

  it('shows "1,500" or "Unknown", and an older answer in words as it was', () => {
    const f = field('collateral', 'print_qty');
    expect(formatAnswer(f, 1500)).toBe('1,500');
    expect(formatAnswer(f, '1500')).toBe('1,500');
    expect(formatAnswer(f, QTY_UNKNOWN)).toBe('Unknown');
    expect(formatAnswer(f, '500–1000')).toBe('500–1000');
    expect(formatAnswer(f, undefined)).toBe('');
  });

  it('tidies older drafts when they open, keeping what it can’t read', () => {
    const t = TYPE_BY_ID.trade_show;
    expect(migrateBrief(t, { handout_qty: '1,000', swag_qty: 'not sure' })).toEqual({
      brief: { handout_qty: 1000, swag_qty: QTY_UNKNOWN },
      changed: true,
    });
    expect(migrateBrief(t, { handout_qty: 300 }).changed).toBe(false);
    expect(migrateBrief(t, { handout_qty: '500–1000' })).toEqual({ brief: { handout_qty: '500–1000' }, changed: false });
    expect(normalizeQuantity(undefined)).toBeUndefined();
    expect((cleanBrief(TYPE_BY_ID.collateral, { usage: ['Printed'], print_qty: '2,500' }) as any).print_qty).toBe(2500);
  });

  it('submits with Unknown, and the request says so', async () => {
    for (const e of [REQ, MGR, OWNER]) await call(e, 'GET', '/api/me');
    await call(OWNER, 'PUT', `/api/admin/people/${MGR}`, { is_approver: true });
    const { request } = await call(REQ, 'POST', '/api/requests', { type_id: 'swag' });
    const brief = {
      objective: 'Tees for the field team at school visits this spring.',
      audience: ['Yondr team (internal)'],
      swag_items: ['T-shirts'],
      ship_to: { line1: '1 Example St', city: 'Example', country: 'United States' },
      budget: 900,
    };
    await call(REQ, 'PATCH', `/api/requests/${request.ref}`, { title: 'Field team tees', due_date: due(30), approver_email: MGR, brief });
    const missing = await call(REQ, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    expect(missing.status).toBe(422);
    expect(JSON.stringify(missing)).toMatch(/swag_qty/);
    await call(REQ, 'PATCH', `/api/requests/${request.ref}`, { brief: { ...brief, swag_qty: QTY_UNKNOWN } });
    const ok = await call(REQ, 'POST', `/api/requests/${request.ref}/actions/submit`, {});
    expect(ok.status).toBe(200);
    const got = await call(REQ, 'GET', `/api/requests/${request.ref}`);
    expect(got.request.brief.swag_qty).toBe(QTY_UNKNOWN);
    expect(formatAnswer(field('swag', 'swag_qty'), got.request.brief.swag_qty)).toBe('Unknown');
    expect(visibleFields(TYPE_BY_ID.swag, got.request.brief).some((f: any) => f.id === 'swag_qty')).toBe(true);
  });
});
