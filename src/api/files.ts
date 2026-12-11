// Files in R2: reference material from the requester, deliverables from marketing (one version per delivery round).
// Uploads stream straight to R2. Downloads go through the Worker after a permission check; anything that a browser
// could run (HTML, SVG, scripts) is always downloaded, never shown inline.

import { STATUSES } from '../../public/js/shared/workflow.js';
import { body, fail, json, now, str } from '../lib/http';
import { FILE_PURPOSES } from '../../public/js/shared/catalog.js';
import { loadVisible, logEvent } from '../lib/requests';
import { isLead, isMarketing, type Me } from '../lib/users';
import { readBack } from './requests';
import { askLibrary, libraryBase } from '../lib/library';

export const MAX_FILE_BYTES = 95 * 1024 * 1024; // Workers accept request bodies up to 100 MB.
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|video\/(mp4|webm)|audio\/(mpeg|mp4|wav))$/;

function cleanName(name: string) {
  return (
    name
      .normalize('NFC')
      .replace(/[\u0000-\u001f\u007f/\\]+/g, '_')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 180) || 'file'
  );
}

export async function upload(env: Env, me: Me, ref: string, request: Request, url: URL) {
  const r = await loadVisible(env, me, ref);
  const kind = url.searchParams.get('kind') === 'deliverable' ? 'deliverable' : 'reference';
  const name = cleanName(decodeURIComponent(url.searchParams.get('name') || 'file'));
  const open = STATUSES[r.status as keyof typeof STATUSES]?.open;
  if (!open) fail(400, 'This request is closed. Reopen it to add files.');
  if (kind === 'deliverable') {
    if (!isMarketing(me) || r.status === 'draft') fail(403, 'Only the marketing team can add deliverables.');
  } else if (!(r.requester_email === me.email || isMarketing(me) || r.approver_email === me.email)) {
    fail(403, 'Only people working on this request can add files.');
  }
  const size = Number(request.headers.get('content-length') || 0);
  if (!size) fail(411, 'The file is empty.');
  if (size > MAX_FILE_BYTES) fail(413, 'Files can be up to 95 MB. Share a link (Google Drive, Dropbox) for bigger files.');
  if (!request.body) fail(400, 'The file is empty.');
  const id = crypto.randomUUID();
  const key = `requests/${r.id}/${kind}/${id}`;
  const type = (request.headers.get('content-type') || 'application/octet-stream').slice(0, 120);
  // The browser sends the file's SHA-256 (for the duplicate check); R2 verifies it, so a wrong one fails the upload.
  const sha = /^[0-9a-f]{64}$/.test(url.searchParams.get('sha256') || '') ? url.searchParams.get('sha256') : null;
  try {
    await env.FILES.put(key, request.body, {
      ...(sha ? { sha256: sha } : {}),
      httpMetadata: { contentType: type },
      customMetadata: { name, uploadedBy: me.email, request: r.ref },
    });
  } catch (e) {
    if (sha) fail(400, 'The file didn’t arrive complete. Try uploading it again.');
    throw e;
  }
  const version = kind === 'deliverable' ? r.revision_count + 1 : 1;
  // Why it was added (reference, use in the design, a requirement, other) and a short note: the designer needs both.
  const purpose = FILE_PURPOSES.some((x) => x.value === url.searchParams.get('purpose')) ? url.searchParams.get('purpose') : null;
  const note = str(url.searchParams.get('note') || '', 300) || null;
  await env.DB.prepare(
    'INSERT INTO files (id, request_id, kind, name, content_type, size, r2_key, version, uploaded_by, created_at, purpose, purpose_note, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, r.id, kind, name, type, size, key, version, me.email, now(), purpose, note, sha)
    .run();
  if (r.status !== 'draft') await logEvent(env, r, me.email, 'file_added', r.status, r.status, { name, kind, version });
  return readBack(env, me, r.ref, 201);
}

export async function download(env: Env, me: Me, id: string, url: URL) {
  const f = await env.DB.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL').bind(id).first<any>();
  if (!f) fail(404, 'File not found.');
  await loadVisible(env, me, String(f.request_id));
  // A file referenced from the Asset Library has no copy here: open it in the library (where its own rules apply).
  if (f.library_asset_id)
    return new Response(null, {
      status: 302,
      headers: { location: f.library_url || `${libraryBase(env)}/a/${f.library_asset_id}`, 'cache-control': 'no-store' },
    });
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) fail(404, 'File not found.');
  const inline = url.searchParams.get('inline') === '1' && INLINE.test(f.content_type || '');
  const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  return new Response(obj.body, {
    headers: {
      'content-type': inline ? f.content_type : 'application/octet-stream',
      'content-length': String(obj.size),
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'cache-control': 'private, max-age=3600',
      'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function removeFile(env: Env, me: Me, id: string) {
  const f = await env.DB.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL').bind(id).first<any>();
  if (!f) fail(404, 'File not found.');
  const r = await loadVisible(env, me, String(f.request_id));
  if (f.uploaded_by !== me.email && !isLead(me)) fail(403, 'Only the person who added a file (or a marketing lead) can remove it.');
  await env.DB.prepare('UPDATE files SET deleted_at = ? WHERE id = ?').bind(now(), id).run();
  if (f.r2_key) await env.FILES.delete(f.r2_key); // a library reference has no copy here
  if (r.status !== 'draft') await logEvent(env, r, me.email, 'file_removed', r.status, r.status, { name: f.name, kind: f.kind });
  return readBack(env, me, r.ref);
}

/** PATCH /api/files/:id { purpose, note }: why a file was added. The person who added it, or a marketing lead. */
export async function fileDetails(env: Env, me: Me, id: string, request: Request) {
  const f = await env.DB.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL').bind(id).first<any>();
  if (!f) fail(404, 'File not found.');
  const r = await loadVisible(env, me, String(f.request_id));
  if (f.uploaded_by !== me.email && !isLead(me))
    fail(403, 'Only the person who added a file (or a marketing lead) can change why it’s here.');
  const b = await body(request);
  const sets: string[] = [];
  const args: unknown[] = [];
  if ('purpose' in b) {
    if (b.purpose && !FILE_PURPOSES.some((x) => x.value === b.purpose)) fail(400, 'Choose why you’re adding this file.');
    sets.push('purpose = ?');
    args.push(b.purpose || null);
  }
  if ('note' in b) {
    sets.push('purpose_note = ?');
    args.push(str(b.note, 300) || null);
  }
  if (sets.length)
    await env.DB.prepare(`UPDATE files SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...args, id)
      .run();
  return readBack(env, me, r.ref);
}

/**
 * POST /api/files/check { sha256 }: has this exact file been uploaded before, somewhere this person can see? Matched by
 * the file's contents (its SHA-256), never its name, type or size. Answers with a minimal preview (file name, the
 * request's ref and title, whether it can be shown as an image) only for requests they may open; files on requests they
 * can't see are never mentioned. It also asks the Asset Library, as the person (src/lib/library.ts):
 *   library: null (couldn't ask: requests only) | { matches: [{ id, title, variant, status, published, current, url,
 *            thumb }], restricted } — restricted: the library has this file, but on nothing this person may see; its id
 *            is never sent to the browser (POST /api/requests/:ref/library asks again and stores it).
 * The browser asks before uploading and lets the person decide (no upload is refused).
 */
export async function checkDuplicate(env: Env, me: Me, request: Request) {
  const b = await body(request);
  const sha = String(b.sha256 || '');
  if (!/^[0-9a-f]{64}$/.test(sha)) fail(400, 'Send the file’s SHA-256.');
  const libraryAsk = askLibrary(env, request, sha); // in parallel with our own check
  const { results } = await env.DB.prepare(
    `SELECT f.id, f.name, f.content_type, f.size, f.created_at, f.uploaded_by, f.request_id, r.ref, r.title
       FROM files f JOIN requests r ON r.id = f.request_id
      WHERE f.sha256 = ? AND f.deleted_at IS NULL AND f.library_asset_id IS NULL ORDER BY f.created_at DESC LIMIT 20`,
  )
    .bind(sha)
    .all<any>();
  const matches = [];
  for (const f of results) {
    try {
      await loadVisible(env, me, String(f.request_id));
    } catch {
      continue;
    }
    matches.push({
      id: f.id,
      name: f.name,
      ref: f.ref,
      title: f.title || 'Untitled request',
      created_at: f.created_at,
      mine: f.uploaded_by === me.email,
      image: /^image\/(png|jpeg|gif|webp|avif)$/.test(f.content_type || ''),
    });
    if (matches.length >= 3) break;
  }
  const lib = await libraryAsk;
  return json({ matches, library: lib ? { matches: lib.matches, restricted: lib.restricted } : null });
}

/**
 * POST /api/requests/:ref/library { sha256, asset_id?, purpose?, note? }: "Use the library asset" instead of uploading
 * a copy. The Worker asks the library again, as the person, for this exact file (by its contents' SHA-256) and stores
 * what the LIBRARY answered, never what the browser says: a visible match (asset_id must be one of them) is stored with
 * its id, title and link; a restricted match by its id only ("Asset Library file"), so colleagues working on the
 * request who have access can open it. Stored as a reference file with no copy in R2 (files.library_*). Same rules as
 * uploading a reference file.
 */
export async function addLibraryRef(env: Env, me: Me, ref: string, request: Request) {
  const r = await loadVisible(env, me, ref);
  if (!STATUSES[r.status as keyof typeof STATUSES]?.open) fail(400, 'This request is closed. Reopen it to add files.');
  if (!(r.requester_email === me.email || isMarketing(me) || r.approver_email === me.email))
    fail(403, 'Only people working on this request can add files.');
  const b = await body(request);
  const sha = String(b.sha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) fail(400, 'Send the file’s SHA-256.');
  const lib = await askLibrary(env, request, sha);
  if (!lib) fail(503, 'The Asset Library didn’t answer. Upload the file instead, or try again.');
  const wanted = str(b.asset_id, 40);
  const m = wanted ? lib.matches.find((x) => x.id === wanted) : lib.matches[0];
  if (!m && !lib.restrictedId) fail(404, 'The Asset Library doesn’t have this file. Upload it instead.');
  const assetId = m ? m.id : lib.restrictedId!;
  const existing = await env.DB.prepare('SELECT id FROM files WHERE request_id = ? AND library_asset_id = ? AND deleted_at IS NULL')
    .bind(r.id, assetId)
    .first();
  if (existing) return readBack(env, me, r.ref);
  const name = m ? [m.title, m.variant].filter(Boolean).join(' · ').slice(0, 180) : 'Asset Library file';
  const url = m ? m.url : `${libraryBase(env)}/a/${assetId}`;
  const purpose = FILE_PURPOSES.some((x) => x.value === b.purpose) ? b.purpose : null;
  const note = str(b.note || '', 300) || null;
  await env.DB.prepare(
    `INSERT INTO files (id, request_id, kind, name, content_type, size, r2_key, version, uploaded_by, created_at, purpose, purpose_note, sha256,
                        library_asset_id, library_url, library_restricted) VALUES (?, ?, 'reference', ?, NULL, 0, '', 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), r.id, name, me.email, now(), purpose, note, sha, assetId, url, m ? 0 : 1)
    .run();
  if (r.status !== 'draft') await logEvent(env, r, me.email, 'file_added', r.status, r.status, { name, kind: 'reference', library: true });
  return readBack(env, me, r.ref, 201);
}
