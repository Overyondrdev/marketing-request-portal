// "We already have this in the Asset Library" (owner's decision, 10 Dec 2026: "If we have it in the library we already
// have it and just need to know they are referencing it"). README "Files already in the Asset Library".
//
// Matched by the file's CONTENTS, never its name, type or size: the browser hashes the bytes (SHA-256) and the library
// compares that with the stored hash of every version of every asset (asset-library src/library-match.js).
//
// The library is asked AS THE PERSON, over the ASSET_LIBRARY service binding (production → yondr-asset-library,
// staging → its staging twin), the pattern Yondr Ops uses for roles: only the person's own Yondr session cookie is
// forwarded (on staging also the staging test session), with the library's CSRF header (X-Yondr-Assets: 1) and this
// site's Origin, which the library accepts on POST /api/library-match only. No token, no secret. The library answers
// only with assets that person may see; a file that exists only on assets they can't see comes back as a generic
// "restricted" match with an id and nothing else.
//
// Anything going wrong (no binding, a timeout, an error) answers null: the portal falls back to its own duplicate check
// and uploads never block.
import { isStaging } from './staging';

const LIBRARY_ORIGIN = 'https://assets.overyondrdev.com'; // the host is not used for routing over a binding
const TIMEOUT_MS = 2500;
const SHA_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[a-z0-9]{4,40}$/;

export type LibraryMatch = {
  id: string;
  title: string;
  variant: string | null;
  status: string;
  published: boolean;
  current: boolean;
  url: string; // the asset page in the library (/a/<id>/<slug>)
  thumb: string | null; // through this portal (/api/library/thumb/<id>), so the person's own session decides
};
export type LibraryAnswer = { matches: LibraryMatch[]; restricted: boolean; restrictedId: string | null };

/** The Cookie header to forward: only the Yondr session (and, on staging, the staging test session). Pure. */
export function forwardCookie(cookieHeader: string | null, staging = false) {
  const names = staging ? ['yondr_session', 'yondr_test_session'] : ['yondr_session'];
  return String(cookieHeader || '')
    .split(/;\s*/)
    .filter((c) => names.includes(c.split('=')[0].trim()))
    .join('; ');
}

export const libraryBase = (env: Env) => String(env.ASSET_LIBRARY_URL || 'https://assets.overyondrdev.com').replace(/\/+$/, '');
const appOrigin = (env: Env) => {
  try {
    return new URL(env.APP_URL || 'https://requests.overyondrdev.com').origin;
  } catch {
    return 'https://requests.overyondrdev.com';
  }
};

/** A library link we trust: an asset page on the library's own host. */
export function safeLibraryUrl(env: Env, url: unknown, id: string) {
  const base = libraryBase(env);
  const u = typeof url === 'string' ? url : '';
  return u.startsWith(`${base}/a/${id}`) && !/[\s"'<>]/.test(u) ? u : `${base}/a/${id}`;
}

/** Ask the library, as this person, whether it has this exact file. null when it can't be asked. */
export async function askLibrary(env: Env, request: Request, sha256: string): Promise<LibraryAnswer | null> {
  const binding = env.ASSET_LIBRARY as Fetcher | undefined;
  const cookie = forwardCookie(request.headers.get('cookie'), isStaging(env));
  if (!binding || typeof binding.fetch !== 'function' || !cookie || !SHA_RE.test(sha256)) return null;
  try {
    const res = await binding.fetch(
      new Request(`${LIBRARY_ORIGIN}/api/library-match`, {
        method: 'POST',
        headers: {
          cookie,
          origin: appOrigin(env),
          'x-yondr-assets': '1',
          'content-type': 'application/json',
          accept: 'application/json',
          'user-agent': 'yondr-marketing-requests',
        },
        body: JSON.stringify({ sha256 }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    if (!res.ok) return null;
    const b = (await res.json().catch(() => null)) as any;
    if (!b || !Array.isArray(b.matches)) return null;
    const matches: LibraryMatch[] = b.matches
      .filter((m: any) => m && typeof m.id === 'string' && ID_RE.test(m.id))
      .slice(0, 5)
      .map((m: any) => ({
        id: m.id,
        title: String(m.title || 'Library asset').slice(0, 200),
        variant: typeof m.variant === 'string' ? m.variant.slice(0, 80) : null,
        status: String(m.status || ''),
        published: !!m.published,
        current: !!m.current,
        url: safeLibraryUrl(env, m.url, m.id),
        thumb: m.thumb_url ? `/api/library/thumb/${m.id}` : null,
      }));
    const restrictedId = !matches.length && b.exists_restricted && typeof b.id === 'string' && ID_RE.test(b.id) ? b.id : null;
    return { matches, restricted: !!restrictedId, restrictedId };
  } catch (e) {
    console.error('asset library check failed; requests only', (e as Error)?.message);
    return null;
  }
}

/**
 * GET /api/library/thumb/:id — a library asset's thumbnail, fetched from the library AS THE PERSON (their session
 * decides; a 404 for anything they may not see). Images only, served sandboxed.
 */
export async function libraryThumb(env: Env, request: Request, id: string) {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const binding = env.ASSET_LIBRARY as Fetcher | undefined;
  const cookie = forwardCookie(request.headers.get('cookie'), isStaging(env));
  if (!binding || !cookie || !ID_RE.test(id)) return notFound();
  try {
    const res = await binding.fetch(
      new Request(`${LIBRARY_ORIGIN}/files/a/${id}/thumb`, {
        headers: { cookie, accept: 'image/*', 'user-agent': 'yondr-marketing-requests' },
        signal: AbortSignal.timeout(TIMEOUT_MS * 2),
      }),
    );
    const type = res.headers.get('content-type') || '';
    if (!res.ok || !/^image\//.test(type)) return notFound();
    return new Response(res.body, {
      headers: {
        'content-type': type,
        'cache-control': 'private, max-age=300',
        'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
        'x-content-type-options': 'nosniff',
      },
    });
  } catch {
    return notFound();
  }
}
