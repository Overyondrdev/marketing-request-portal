// "We already have this in the Asset Library" (owner's decision, 10 Dec 2026): when a file someone adds is exactly a
// file in the Asset Library (matched by its contents, its SHA-256, never its name), the default is to reference the
// library asset instead of uploading a copy. The Worker asks the library as the person (src/lib/library.ts); if the
// library can't be reached, `library` is null and nothing here shows: the upload goes ahead as before.
import { api } from './api.js';
import { html, dialog, icon } from './ui.js';

/**
 * Ask before uploading: { matches (this portal's own requests), library (null | { matches, restricted }) }.
 * Never throws: on any error there is simply nothing to show.
 */
export async function checkFile(sha) {
  if (!sha) return { matches: [], library: null };
  return api
    .post('/api/files/check', { sha256: sha })
    .then((d) => ({ matches: d.matches || [], library: d.library || null }))
    .catch(() => ({ matches: [], library: null }));
}

/** Is there a library match to offer? */
export const hasLibraryMatch = (library) => !!(library && (library.matches?.length || library.restricted));

/**
 * The choice when the library has the file: 'library' (the default: reference it), 'upload' (upload anyway, e.g. an
 * edited copy) or null (don't add it). For a restricted match (the library has it, but not where this person can see
 * it) the message stays generic and "Use our copy" references it by id only.
 */
export async function libraryChoice(file, library) {
  const m = library.matches?.[0];
  const v = await dialog({
    title: 'We already have this in the Asset Library',
    text: m
      ? `“${file.name}” is the same file as this Asset Library asset (matched by the file’s contents, not its name). Use the library asset instead of uploading a copy.`
      : 'We already have this file in the Asset Library. We’ll use our copy.',
    body: m
      ? html`<ul class="dup-list">
            <li class="dup lib-match">
              ${m.thumb ? html`<img class="thumb lib" src="${m.thumb}" alt="" loading="lazy" />` : html`<span class="thumb ico">${icon('file', 20)}</span>`}
              <span class="dup-txt"
                ><strong>${[m.title, m.variant].filter(Boolean).join(' · ')}</strong
                ><span class="small muted"
                  >${m.published ? 'Asset Library' : 'Asset Library · not published yet'}${m.current ? '' : ' · an earlier version'} ·
                  <a href="${m.url}" target="_blank" rel="noopener">Open in the library</a></span
                ></span
              >
            </li>
          </ul>
          <p class="small muted">Edited it? Upload yours instead, so the team gets your version.</p>`
      : html`<p class="small muted">Edited it? Upload yours instead, so the team gets your version.</p>`,
    confirm: m ? 'Use the library asset' : 'Use our copy',
    alt: 'Upload anyway',
    cancel: 'Don’t add it',
  });
  return v === 'alt' ? 'upload' : v === null ? null : 'library';
}

/** Store the reference on the request (the Worker asks the library again and keeps what it answers). */
export const useLibraryAsset = (ref, sha, library, extra = {}) =>
  api.post(`/api/requests/${encodeURIComponent(ref)}/library`, { sha256: sha, asset_id: library.matches?.[0]?.id || undefined, ...extra });
