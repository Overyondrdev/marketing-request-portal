// People's Google profile photos for avatars (owner, Dec 2026: "so that when we see who is in the loop we can easily
// recognize them"). The sign-in (auth.overyondrdev.com) keeps each person's photo when they sign in and serves them to
// signed-in staff (`/api/people/photos`; overyondr-website-v1 docs/PLATFORM.md §8). The browser asks once per page
// load (cached for the tab for 15 minutes) and shows the images straight from lh3.googleusercontent.com, with no
// referrer (CSP img-src allows exactly that host). Anyone without a photo (not signed in since the change, staging's
// fictional people, or an image that fails) keeps their initials in a coloured circle: avatar() in ui.js draws the
// initials and lays the photo over them.

export const PHOTOS_URL = 'https://auth.overyondrdev.com/api/people/photos';
const PHOTO_HOST = 'lh3.googleusercontent.com';
const CACHE_KEY = 'mrp.photos.v1';
const CACHE_MS = 15 * 60_000;

/** @type {Map<string, string>} */
const photos = new Map();
const broken = new Set();

/** Only https images on Google's photo host are ever shown. Pure. */
export function safePhoto(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'https:' && u.hostname === PHOTO_HOST && !u.username && !u.password && !u.port ? u.href : '';
  } catch {
    return '';
  }
}

/** The photo to show for this address, or '' (no photo, or it failed to load in this tab). */
export function photoOf(email) {
  const e = String(email || '').toLowerCase();
  return e && !broken.has(e) ? photos.get(e) || '' : '';
}

/** Replace the known photos ({ email: url }); anything that isn't a Google photo address is ignored. */
export function setPhotos(map) {
  photos.clear();
  for (const [email, url] of Object.entries(map || {})) {
    const u = safePhoto(url);
    if (u) photos.set(String(email).toLowerCase(), u);
  }
}

/** A photo failed to load: forget it for this tab, so it falls back to initials everywhere. */
export function markBroken(email) {
  broken.add(String(email || '').toLowerCase());
}

/** The <img> laid over an avatar's initials (alt="": the avatar itself carries the name, or is hidden next to it). */
export function photoImg(email, src) {
  const img = document.createElement('img');
  img.className = 'av-img';
  img.alt = '';
  img.src = src;
  img.referrerPolicy = 'no-referrer';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.dataset.for = String(email || '').toLowerCase();
  return img;
}

/** Give avatars drawn before the photos arrived their photo (avatar() draws later ones with it). */
export function paintPhotos(root = globalThis.document) {
  if (!root) return;
  for (const el of root.querySelectorAll('.avatar[data-av]:not(.has-photo)')) {
    const src = photoOf(el.dataset.av);
    if (!src) continue;
    el.classList.add('has-photo');
    el.append(photoImg(el.dataset.av, src));
  }
}

function readCache() {
  try {
    const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
    return c && Date.now() - c.at < CACHE_MS ? c.photos : null;
  } catch {
    return null;
  }
}
function writeCache(map) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), photos: map }));
  } catch {}
}

/**
 * Load the photos once (never throws; without them everyone keeps their initials). Signed-in staff only: on staging's
 * test sign-in or locally, the sign-in answers 401 and nothing changes.
 */
export async function loadPhotos({ fetchFn = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const cached = readCache();
  if (cached) {
    setPhotos(cached);
    paintPhotos();
    return photos.size;
  }
  // A time limit that ends with the answer (an unread body would otherwise keep the request open until it fires).
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(PHOTOS_URL, { credentials: 'include', headers: { accept: 'application/json' }, signal: ctrl.signal });
    const d = await res.json().catch(() => null); // read it either way, so the request finishes
    if (!res.ok || !d) return 0;
    setPhotos(d.photos || {});
    writeCache(Object.fromEntries(photos));
    paintPhotos();
  } catch {
    // Offline, blocked or slow: initials it is.
  } finally {
    clearTimeout(timer);
  }
  return photos.size;
}

// An image that fails (removed photo, offline, blocked) goes, and its initials show again.
if (typeof document !== 'undefined')
  document.addEventListener(
    'error',
    (e) => {
      const t = e.target;
      if (!(t instanceof HTMLImageElement) || !t.classList.contains('av-img')) return;
      markBroken(t.dataset.for);
      t.parentElement?.classList.remove('has-photo');
      t.remove();
    },
    true,
  );
