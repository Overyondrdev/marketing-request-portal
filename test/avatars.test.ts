// People's Google profile photos as avatars (owner, Dec 2026), with first and last initials on a brand tint as the
// fallback: for people without a photo (not signed in since the change, staging's fictional people), when the sign-in
// can't be reached, and when an image fails. Only Google's photo host is ever used, with no referrer. Since the UI kit
// rollout (handbook 13 "UI kit") avatar() is a thin wrapper over the kit's yondr-avatar.js (an unchanged copy).
import { describe, expect, it } from 'vitest';
import { avatar, person } from '../public/js/lib/ui.js';

const YA = (globalThis as any).YondrAvatar;
const SAM = 'sam.requester@overyondr.com';
const PHOTO = 'https://lh3.googleusercontent.com/a/ACg8ocSample=s96-c';
const PHOTOS_URL = 'https://auth.overyondrdev.com/api/people/photos';
const s = (x: unknown) => String(x);
const reset = (photos: Record<string, string> = {}) => {
  YA._reset();
  YA.set({ photos });
};

describe('avatars (UI kit)', () => {
  it('shows first and last initials on a brand tint when there is no photo', () => {
    reset();
    const a = s(avatar(SAM, 'Sam Requester', 'sm'));
    expect(a).toMatch(/class="y-av y-av--sm avatar sm"/);
    expect(a).toMatch(/data-tint="\d"/);
    expect(a).toContain(`data-y-av="${SAM}"`);
    expect(a).toContain('<span class="y-av-ini">SR</span>');
    expect(a).toContain('aria-hidden="true"');
    expect(a).not.toContain('<img');
  });

  it('shows the Google photo (initials kept for a failure), with no referrer and an empty alt (the name is beside it)', () => {
    reset({ [SAM]: PHOTO });
    const a = s(avatar(SAM, 'Sam Requester', 'sm'));
    expect(a).toContain('has-photo');
    expect(a).toContain('<span class="y-av-ini">SR</span><img'); // kept under the photo for when it fails
    expect(a).toContain(`src="${PHOTO}"`);
    expect(a).toContain('referrerpolicy="no-referrer"');
    expect(a).toContain('alt=""');
    expect(a).toContain('aria-hidden="true"');
    // In a person chip the written name is the text; the avatar stays hidden from screen readers.
    expect(s(person(SAM, { [SAM]: 'Sam Requester' }))).toContain('<span class="nm">Sam Requester</span>');
  });

  it('names a standalone avatar for screen readers', () => {
    reset({ [SAM]: PHOTO });
    const a = s(avatar(SAM, 'Sam Requester', 'sm', { label: 'Assigned to Sam Requester' }));
    expect(a).toContain('role="img" aria-label="Assigned to Sam Requester"');
    expect(a).not.toContain('aria-hidden');
  });

  it('maps the portal’s sizes onto the kit’s', () => {
    reset();
    expect(s(avatar(SAM, 'Sam Requester'))).toContain('class="y-av y-av--md avatar"');
    expect(s(avatar(SAM, 'Sam Requester', 'xs'))).toContain('y-av--xs avatar xs');
    expect(s(avatar(SAM, 'Sam Requester', 'lg'))).toContain('y-av--lg avatar lg');
  });

  it('never uses an image from anywhere but Google’s photo host', () => {
    for (const bad of [
      'http://lh3.googleusercontent.com/a/x',
      'https://evil.example/x.png',
      'javascript:alert(1)',
      'https://lh3.googleusercontent.com.evil.example/a',
    ])
      expect(YA.safePhoto(bad)).toBe('');
    reset({ [SAM]: 'https://evil.example/x.png' });
    expect(s(avatar(SAM, 'Sam Requester'))).not.toContain('<img');
    expect(s(avatar('x@overyondr.com', 'X "><script>'))).not.toContain('<script>');
  });

  it('asks the sign-in once with the person’s session, and carries on without photos when it can’t', async () => {
    reset();
    const calls: [string, any][] = [];
    const ok = async (url: string, init: any) => {
      calls.push([url, init]);
      if (url.endsWith('/api/people')) return Response.json({ people: [{ email: 'nia@overyondr.com', name: 'Nia Newboss' }] });
      return Response.json({ photos: { 'NIA@overyondr.com': PHOTO, 'bad@overyondr.com': 'https://evil.example/b.png' } });
    };
    expect((await YA.load({ fetchFn: ok as any })).photos).toBe(1);
    expect(calls.map((c) => c[0])).toContain(PHOTOS_URL);
    expect(calls[0][1].credentials).toBe('include');
    expect(YA.photoOf('nia@overyondr.com')).toBe(PHOTO);
    expect(YA.photoOf('bad@overyondr.com')).toBe('');
    // Signed in with staging's test sign-in (or locally): the sign-in says 401, and nothing changes.
    reset();
    expect((await YA.load({ fetchFn: (async () => Response.json({ error: 'sign in' }, { status: 401 })) as any })).photos).toBe(0);
    reset();
    expect(
      (
        await YA.load({
          fetchFn: (async () => {
            throw new TypeError('offline');
          }) as any,
        })
      ).photos,
    ).toBe(0);
    expect(s(avatar('nia@overyondr.com', 'Nia Newboss'))).toContain('<span class="y-av-ini">NN</span>');
  });
});
