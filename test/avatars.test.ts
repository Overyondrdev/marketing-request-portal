// People's Google profile photos as avatars (owner, Dec 2026), with the initials in a coloured circle as the fallback:
// for people without a photo (not signed in since the change, staging's fictional people), when the sign-in can't
// be reached, and when an image fails. Only Google's photo host is ever used, with no referrer.
import { describe, expect, it } from 'vitest';
import { avatar, person } from '../public/js/lib/ui.js';
import { loadPhotos, markBroken, photoOf, safePhoto, setPhotos, PHOTOS_URL } from '../public/js/lib/photos.js';

const SAM = 'sam.requester@overyondr.com';
const PHOTO = 'https://lh3.googleusercontent.com/a/ACg8ocSample=s96-c';
const s = (x: unknown) => String(x);

describe('avatars', () => {
  it('shows initials in a coloured circle when there is no photo', () => {
    setPhotos({});
    const a = s(avatar(SAM, 'Sam Requester', 'sm'));
    expect(a).toMatch(/class="avatar sm tint-\d"/);
    expect(a).toContain('<span class="av-ini">SR</span>');
    expect(a).toContain('aria-hidden="true"');
    expect(a).not.toContain('<img');
  });

  it('shows the Google photo (initials kept for a failure), with no referrer and an empty alt (the name is beside it)', () => {
    setPhotos({ [SAM]: PHOTO });
    const a = s(avatar(SAM, 'Sam Requester', 'sm'));
    expect(a).toContain('has-photo');
    expect(a).toContain('<span class="av-ini">SR</span><img'); // kept under the photo for when it fails
    expect(a).toContain(`src="${PHOTO}"`);
    expect(a).toContain('referrerpolicy="no-referrer"');
    expect(a).toContain('alt=""');
    expect(a).toContain('aria-hidden="true"');
    // In a person chip the written name is the text; the avatar stays hidden from screen readers.
    expect(s(person(SAM, { [SAM]: 'Sam Requester' }))).toContain('<span class="nm">Sam Requester</span>');
  });

  it('names a standalone avatar for screen readers', () => {
    setPhotos({ [SAM]: PHOTO });
    const a = s(avatar(SAM, 'Sam Requester', 'sm', { label: 'Assigned to Sam Requester' }));
    expect(a).toContain('role="img" aria-label="Assigned to Sam Requester"');
    expect(a).not.toContain('aria-hidden');
  });

  it('never uses an image from anywhere but Google’s photo host', () => {
    for (const bad of [
      'http://lh3.googleusercontent.com/a/x',
      'https://evil.example/x.png',
      'javascript:alert(1)',
      'https://lh3.googleusercontent.com.evil.example/a',
    ])
      expect(safePhoto(bad)).toBe('');
    setPhotos({ [SAM]: 'https://evil.example/x.png' });
    expect(s(avatar(SAM, 'Sam Requester'))).not.toContain('<img');
    expect(s(avatar('x@overyondr.com', 'X "><script>'))).not.toContain('<script>');
  });

  it('falls back to initials when an image fails, for the rest of the visit', () => {
    setPhotos({ [SAM]: PHOTO });
    markBroken(SAM.toUpperCase());
    expect(photoOf(SAM)).toBe('');
    expect(s(avatar(SAM, 'Sam Requester'))).not.toContain('<img');
  });

  it('asks the sign-in once with the person’s session, and carries on without photos when it can’t', async () => {
    setPhotos({});
    const calls: [string, any][] = [];
    const ok = async (url: string, init: any) => {
      calls.push([url, init]);
      return Response.json({ photos: { 'NIA@overyondr.com': PHOTO, 'bad@overyondr.com': 'https://evil.example/b.png' } });
    };
    expect(await loadPhotos({ fetchFn: ok as any })).toBe(1);
    expect(calls[0][0]).toBe(PHOTOS_URL);
    expect(calls[0][1].credentials).toBe('include');
    expect(photoOf('nia@overyondr.com')).toBe(PHOTO);
    expect(photoOf('bad@overyondr.com')).toBe('');
    // Signed in with staging's test sign-in (or locally): the sign-in says 401, and nothing changes.
    setPhotos({});
    expect(await loadPhotos({ fetchFn: (async () => Response.json({ error: 'sign in' }, { status: 401 })) as any })).toBe(0);
    expect(
      await loadPhotos({
        fetchFn: (async () => {
          throw new TypeError('offline');
        }) as any,
      }),
    ).toBe(0);
    expect(s(avatar('nia@overyondr.com', 'Nia Newboss'))).toContain('<span class="av-ini">NN</span>');
  });
});
