// Media releases (README "Media releases"; owner, 11 Dec 2026): the signed releases on a request, the check before work
// starts, and the official release forms (templates) owners and admins upload.
//
//   PUT    /api/requests/:ref/releases?name=&sha256=   upload a signed release (PDF or image)       canEditReleases
//   PATCH  /api/requests/:ref/release                  { templates?, confirmed?, none?, none_reason? }
//   POST   /api/requests/:ref/release/check            { decision: 'verified'|'changes', note }     canCheckReleases
//   GET    /api/releases/:id[?inline=1]                open or download one (audited)              canSeeReleases
//   DELETE /api/releases/:id                           remove one (the R2 object goes too)
//   GET    /api/release-templates                      active forms (+ all for admins), the Operations contact
//   PUT    /api/release-templates?title=&note=&name=   add a form (admins)
//   PATCH  /api/release-templates/:id                  { title?, note?, active?, sort? } (admins)
//   PUT    /api/release-templates/:id/file?name=       replace the file (admins)
//   GET    /api/release-templates/:id                  download (signed-in staff)
//   POST   /api/release-templates/ask                  { ref? } ask the Operations contact for the current form
//   PUT    /api/admin/release-contact                  { email | null } the Operations contact (admins)
//   GET    /api/admin/releases                         open requests that need a release (leads and admins)
// Releases hold personal data: only the requester, the approver, the assignee, and marketing leads and admins see them;
// never followers, collaborators, the duplicate check, the Asset Library or Yondr Tasks.

import { RELEASE_FILE_TYPES, TEMPLATE_FILE_TYPES, TYPE_BY_ID } from '../../public/js/shared/catalog.js';
import { RELEASE_STATES, canCheckReleases, canEditReleases, canSeeReleases } from '../../public/js/shared/workflow.js';
import { allowedDomain } from '../lib/access';
import { body, fail, isEmail, json, now, str } from '../lib/http';
import { notify } from '../lib/notify';
import { loadVisible, logEvent } from '../lib/requests';
import { clearReview, logAccess, neededFor, opsContact, refreshRelease, releaseCount, type ReleaseRow } from '../lib/releases';
import { audit, ensureUser, isAdmin, isLead, leads, namesFor, type Me } from '../lib/users';
import { readBack } from './requests';

export const MAX_RELEASE_BYTES = 25 * 1024 * 1024;
const INLINE = /^(image\/(png|jpeg|webp)|application\/pdf)$/;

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

/** Content type from the header, or from the file name when the browser sent none (HEIC often has none). */
function typeOf(request: Request, name: string) {
  const h = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (h && h !== 'application/octet-stream') return h;
  const ext = name.toLowerCase().split('.').pop() || '';
  return (
    (
      {
        pdf: 'application/pdf',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        webp: 'image/webp',
        heic: 'image/heic',
        heif: 'image/heif',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        doc: 'application/msword',
      } as Record<string, string>
    )[ext] || h
  );
}

function sized(request: Request, max: number) {
  const size = Number(request.headers.get('content-length') || 0);
  if (!size || !request.body) fail(411, 'The file is empty.');
  if (size > max) fail(413, `Files can be up to ${Math.round(max / 1024 / 1024)} MB.`);
  return size;
}

const sendFile = (obj: R2ObjectBody, name: string, contentType: string | null, inline: boolean) => {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  return new Response(obj.body, {
    headers: {
      'content-type': inline ? contentType || 'application/octet-stream' : 'application/octet-stream',
      'content-length': String(obj.size),
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      // Personal data: never kept by a shared cache, and only briefly by the browser.
      'cache-control': 'private, no-store',
      'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'x-content-type-options': 'nosniff',
    },
  });
};

const rq = (r: ReleaseRow) => ({ id: r.id, ref: r.ref, title: r.title, type_name: TYPE_BY_ID[r.type_id]?.name });

/** Who checks a release that was just added: the assignee, or the leads while nobody is assigned. */
async function checkers(env: Env, r: ReleaseRow) {
  return r.assignee_email ? [r.assignee_email] : await leads(env);
}

// ------------------------------------------------------------------ on a request
export async function uploadRelease(env: Env, ctx: ExecutionContext, me: Me, ref: string, request: Request, url: URL) {
  const r = (await loadVisible(env, me, ref)) as ReleaseRow;
  if (!canEditReleases(me, r)) fail(403, 'Only the requester (or the person doing the work) can add media releases.');
  if (!neededFor(r).needed) fail(400, 'This request doesn’t make new photos or video, so it doesn’t need a media release.');
  const name = cleanName(decodeURIComponent(url.searchParams.get('name') || 'release'));
  const type = typeOf(request, name);
  if (!RELEASE_FILE_TYPES.includes(type)) fail(415, 'Upload the signed release as a PDF or a photo (JPG, PNG, WebP or HEIC).');
  const size = sized(request, MAX_RELEASE_BYTES);
  const id = crypto.randomUUID();
  const key = `releases/${r.id}/${id}`;
  const sha = /^[0-9a-f]{64}$/.test(url.searchParams.get('sha256') || '') ? url.searchParams.get('sha256') : null;
  try {
    await env.FILES.put(key, request.body, {
      ...(sha ? { sha256: sha } : {}),
      httpMetadata: { contentType: type },
      customMetadata: { kind: 'media-release', request: r.ref },
    });
  } catch (e) {
    if (sha) fail(400, 'The file didn’t arrive complete. Try uploading it again.');
    throw e;
  }
  await env.DB.prepare(
    'INSERT INTO media_releases (id, request_id, name, content_type, size, r2_key, sha256, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, r.id, name, type, size, key, sha, me.email, now())
    .run();
  // New releases need a new look; uploading one also means people do appear.
  await clearReview(env, r.id);
  await env.DB.prepare('UPDATE requests SET release_none = NULL, release_none_reason = NULL WHERE id = ?').bind(r.id).run();
  await logAccess(env, me.email, 'upload', r.id, id);
  const after = await refreshRelease(env, r.id);
  if (r.status !== 'draft') {
    // No file names in the timeline: everyone who sees the request sees it, and names can be people's names.
    await logEvent(env, r, me.email, 'release_added', r.status, r.status, { count: await releaseCount(env, r.id) });
    if (after?.release_state === 'uploaded')
      await notify(env, ctx, await checkers(env, r), {
        kind: 'release_uploaded',
        actor: me.email,
        request: rq(r),
        actionNeeded: true,
        subject: `Media release to check: ${r.title} (${r.ref})`,
        text: `${me.name || me.email.split('@')[0]} added a signed media release. Check it’s the right one before work starts.`,
        cta: 'Check the release',
      });
  }
  return readBack(env, me, r.ref, 201);
}

export async function patchRelease(env: Env, me: Me, ref: string, request: Request) {
  const r = (await loadVisible(env, me, ref)) as ReleaseRow;
  if (!canEditReleases(me, r)) fail(403, 'Only the requester (or the person doing the work) can change the media release.');
  const b = await body(request);
  const sets: string[] = [];
  const args: unknown[] = [];
  let reset = false;
  const ts = now();
  if ('templates' in b) {
    const ids = Array.isArray(b.templates) ? [...new Set(b.templates.map((x: unknown) => str(x, 40)).filter(Boolean))].slice(0, 20) : [];
    if (ids.length) {
      const { results } = await env.DB.prepare(
        `SELECT id FROM release_templates WHERE active = 1 AND id IN (${ids.map(() => '?').join(',')})`,
      )
        .bind(...ids)
        .all<{ id: string }>();
      if (results.length !== ids.length) fail(400, 'Choose from the current release forms.');
    }
    sets.push('release_templates = ?');
    args.push(JSON.stringify(ids));
  }
  if ('confirmed' in b) {
    if (typeof b.confirmed !== 'boolean') fail(400, 'Confirm with a yes or no.');
    if (b.confirmed !== !!r.release_confirmed_at) {
      sets.push('release_confirmed_at = ?', 'release_confirmed_by = ?');
      args.push(b.confirmed ? ts : null, b.confirmed ? me.email : null);
      reset = true;
    }
  }
  if ('none' in b) {
    if (typeof b.none !== 'boolean') fail(400, 'Choose yes or no.');
    const reason = str(b.none_reason, 300);
    if (b.none && reason.length < 3)
      fail(400, 'Say briefly why no release is needed, e.g. “Product only, no people”.', {
        errors: { media_release: 'Say briefly why no release is needed.' },
      });
    if (b.none !== !!r.release_none || reason !== (r.release_none_reason || '')) {
      sets.push('release_none = ?', 'release_none_reason = ?');
      args.push(b.none ? 1 : null, b.none ? reason : null);
      if (b.none !== !!r.release_none) reset = true;
    }
  } else if ('none_reason' in b && r.release_none) {
    sets.push('release_none_reason = ?');
    args.push(str(b.none_reason, 300) || r.release_none_reason);
  }
  if (!sets.length) return readBack(env, me, r.ref);
  await env.DB.prepare(`UPDATE requests SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...args, r.id)
    .run();
  if (reset) await clearReview(env, r.id);
  await refreshRelease(env, r.id);
  if (r.status !== 'draft' && reset)
    await logEvent(env, r, me.email, 'release_updated', r.status, r.status, {
      ...('none' in b ? { none: !!b.none } : {}),
      ...('confirmed' in b ? { confirmed: !!b.confirmed } : {}),
    });
  return readBack(env, me, r.ref);
}

export async function checkRelease(env: Env, ctx: ExecutionContext, me: Me, ref: string, request: Request) {
  const r = (await loadVisible(env, me, ref)) as ReleaseRow;
  if (!canCheckReleases(me, r))
    fail(403, 'A marketing lead or admin, or the person assigned to the work, checks media releases (never on their own request).');
  const b = await body(request);
  const decision = b.decision;
  const note = str(b.note, 2000);
  if (decision !== 'verified' && decision !== 'changes') fail(400, 'Choose “Release verified” or “Needs a different release”.');
  const files = await releaseCount(env, r.id);
  if (decision === 'verified' && !(files > 0 && r.release_confirmed_at)) fail(409, 'There is no confirmed, signed release to verify yet.');
  if (decision === 'changes' && !note) fail(400, 'Tell the requester which release is needed, so they can get it signed.');
  if (decision === 'changes' && !files && !r.release_none) fail(409, 'Nothing has been added yet. The requester has been asked for it.');
  const ts = now();
  await env.DB.prepare(
    'UPDATE requests SET release_review = ?, release_review_by = ?, release_review_at = ?, release_review_note = ?, updated_at = ? WHERE id = ?',
  )
    .bind(decision, me.email, ts, note || null, ts, r.id)
    .run();
  await logAccess(env, me.email, decision, r.id);
  await logEvent(env, r, me.email, decision === 'verified' ? 'release_verified' : 'release_changes', r.status, r.status, {});
  // The note to the requester is part of the conversation (a system line), so everyone involved sees what's needed.
  if (note)
    await env.DB.prepare("INSERT INTO comments (request_id, author_email, kind, body, created_at) VALUES (?, ?, 'system', ?, ?)")
      .bind(r.id, me.email, `${decision === 'verified' ? 'Media release verified' : 'Needs a different media release'}: ${note}`, ts)
      .run();
  await refreshRelease(env, r.id);
  const who = me.name || me.email.split('@')[0];
  if (decision === 'changes')
    await notify(env, ctx, [r.requester_email], {
      kind: 'release_changes',
      actor: me.email,
      request: rq(r),
      actionNeeded: true,
      subject: `A different media release is needed: ${r.title} (${r.ref})`,
      text: `${who} checked the media release and needs a different one before work can start.`,
      quote: note,
      cta: 'Add the right release',
    });
  else
    await notify(env, ctx, [r.requester_email, r.assignee_email], {
      kind: 'release_verified',
      actor: me.email,
      request: rq(r),
      text: `${who} verified the media release. Work can go ahead.`,
      quote: note || undefined,
    });
  return readBack(env, me, r.ref);
}

/** GET /api/releases/:id: open (inline) or download one signed release. Audited. */
export async function downloadRelease(env: Env, me: Me, id: string, url: URL) {
  const f = await env.DB.prepare('SELECT * FROM media_releases WHERE id = ? AND deleted_at IS NULL').bind(id).first<any>();
  if (!f) fail(404, 'File not found.');
  const r = await loadVisible(env, me, String(f.request_id));
  if (!canSeeReleases(me, r)) fail(404, 'File not found.');
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) fail(404, 'File not found.');
  const inline = url.searchParams.get('inline') === '1' && INLINE.test(f.content_type || '');
  await logAccess(env, me.email, inline ? 'view' : 'download', r.id, f.id);
  return sendFile(obj, f.name, f.content_type, inline);
}

export async function removeRelease(env: Env, me: Me, id: string) {
  const f = await env.DB.prepare('SELECT * FROM media_releases WHERE id = ? AND deleted_at IS NULL').bind(id).first<any>();
  if (!f) fail(404, 'File not found.');
  const r = (await loadVisible(env, me, String(f.request_id))) as ReleaseRow;
  if (!canSeeReleases(me, r)) fail(404, 'File not found.');
  if (!((f.uploaded_by === me.email && canEditReleases(me, r)) || isLead(me)))
    fail(403, 'Only the person who added a release (or a marketing lead) can remove it.');
  await env.DB.prepare('UPDATE media_releases SET deleted_at = ?, deleted_by = ? WHERE id = ?').bind(now(), me.email, id).run();
  await env.FILES.delete(f.r2_key);
  await clearReview(env, r.id);
  await logAccess(env, me.email, 'remove', r.id, id);
  await refreshRelease(env, r.id);
  if (r.status !== 'draft') await logEvent(env, r, me.email, 'release_removed', r.status, r.status, {});
  return readBack(env, me, r.ref);
}

// ------------------------------------------------------------------ the official forms
export async function listTemplates(env: Env, me: Me) {
  const admin = isAdmin(me);
  const { results } = await env.DB.prepare(
    `SELECT id, title, note, file_name, content_type, size, active, sort, created_by, created_at, updated_by, updated_at
       FROM release_templates ${admin ? '' : 'WHERE active = 1'} ORDER BY active DESC, sort, title`,
  ).all<any>();
  const contact = await opsContact(env);
  const names = await namesFor(env, [contact, ...results.map((t) => t.updated_by || t.created_by)]);
  return json({
    templates: results.map((t) => ({ ...t, active: !!t.active })),
    ops_contact: contact ? { email: contact, name: names[contact] } : null,
    names,
    can_manage: admin,
  });
}

export async function createTemplate(env: Env, me: Me, request: Request, url: URL) {
  if (!isAdmin(me)) fail(403, 'Only owners and admins can add media release forms.');
  const title = str(url.searchParams.get('title') || '', 80);
  if (title.length < 2) fail(400, 'Name the form, e.g. “Adult release”.');
  const note = str(url.searchParams.get('note') || '', 300) || null;
  const name = cleanName(decodeURIComponent(url.searchParams.get('name') || 'release-form.pdf'));
  const type = typeOf(request, name);
  if (!TEMPLATE_FILE_TYPES.includes(type)) fail(415, 'Upload the form as a PDF or a Word document.');
  const size = sized(request, MAX_RELEASE_BYTES);
  const id = crypto.randomUUID();
  const key = `release-templates/${id}`;
  await env.FILES.put(key, request.body, { httpMetadata: { contentType: type }, customMetadata: { kind: 'release-template', name } });
  const sort = (await env.DB.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM release_templates').first<{ n: number }>())?.n || 1;
  await env.DB.prepare(
    `INSERT INTO release_templates (id, title, note, file_name, content_type, size, r2_key, active, sort, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  )
    .bind(id, title, note, name, type, size, key, sort, me.email, now())
    .run();
  await audit(env, me.email, 'release_template_added', id, { title });
  return listTemplates(env, me);
}

export async function updateTemplate(env: Env, me: Me, id: string, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only owners and admins can change media release forms.');
  const t = await env.DB.prepare('SELECT * FROM release_templates WHERE id = ?').bind(id).first<any>();
  if (!t) fail(404, 'Form not found.');
  const b = await body(request);
  const sets: string[] = [];
  const args: unknown[] = [];
  if ('title' in b) {
    const title = str(b.title, 80);
    if (title.length < 2) fail(400, 'Name the form, e.g. “Adult release”.');
    sets.push('title = ?');
    args.push(title);
  }
  if ('note' in b) {
    sets.push('note = ?');
    args.push(str(b.note, 300) || null);
  }
  if ('active' in b) {
    if (typeof b.active !== 'boolean') fail(400, 'Switch it on or off.');
    sets.push('active = ?');
    args.push(b.active ? 1 : 0);
  }
  if ('sort' in b && Number.isInteger(b.sort)) {
    sets.push('sort = ?');
    args.push(b.sort);
  }
  if (sets.length) {
    await env.DB.prepare(`UPDATE release_templates SET ${sets.join(', ')}, updated_by = ?, updated_at = ? WHERE id = ?`)
      .bind(...args, me.email, now(), id)
      .run();
    await audit(env, me.email, 'release_template_updated', id, b);
  }
  return listTemplates(env, me);
}

export async function replaceTemplateFile(env: Env, me: Me, id: string, request: Request, url: URL) {
  if (!isAdmin(me)) fail(403, 'Only owners and admins can change media release forms.');
  const t = await env.DB.prepare('SELECT * FROM release_templates WHERE id = ?').bind(id).first<any>();
  if (!t) fail(404, 'Form not found.');
  const name = cleanName(decodeURIComponent(url.searchParams.get('name') || t.file_name));
  const type = typeOf(request, name);
  if (!TEMPLATE_FILE_TYPES.includes(type)) fail(415, 'Upload the form as a PDF or a Word document.');
  const size = sized(request, MAX_RELEASE_BYTES);
  // A new key, so a browser that has the old version never mixes them up; the old object goes.
  const key = `release-templates/${crypto.randomUUID()}`;
  await env.FILES.put(key, request.body, { httpMetadata: { contentType: type }, customMetadata: { kind: 'release-template', name } });
  await env.DB.prepare(
    'UPDATE release_templates SET file_name = ?, content_type = ?, size = ?, r2_key = ?, updated_by = ?, updated_at = ? WHERE id = ?',
  )
    .bind(name, type, size, key, me.email, now(), id)
    .run();
  await env.FILES.delete(t.r2_key);
  await audit(env, me.email, 'release_template_file', id, { name });
  return listTemplates(env, me);
}

/** Any signed-in member of staff downloads an active form; admins any form. */
export async function downloadTemplate(env: Env, me: Me, id: string) {
  const t = await env.DB.prepare('SELECT * FROM release_templates WHERE id = ?').bind(id).first<any>();
  if (!t || (!t.active && !isAdmin(me))) fail(404, 'Form not found.');
  const obj = await env.FILES.get(t.r2_key);
  if (!obj) fail(404, 'Form not found.');
  return sendFile(obj, t.file_name, t.content_type, false);
}

/** "Ask the Operations team": tell the Operations contact someone needs the current form. Once a day per person. */
export async function askForForm(env: Env, ctx: ExecutionContext, me: Me, request: Request) {
  const contact = await opsContact(env);
  if (!contact) fail(409, 'No Operations contact is set yet. Ask the Operations team for the current media release form.');
  const b = await body(request);
  let r: any = null;
  if (b.ref) r = await loadVisible(env, me, str(b.ref, 20));
  const recent = await env.DB.prepare(
    "SELECT 1 FROM notifications WHERE kind = 'release_form_asked' AND actor_email = ? AND email = ? AND created_at > ? LIMIT 1",
  )
    .bind(me.email, contact, new Date(Date.now() - 20 * 3600e3).toISOString())
    .first();
  if (recent) fail(429, 'You asked today. The Operations team has your message and will send you the form.');
  const who = me.name || me.email.split('@')[0];
  await notify(env, ctx, [contact], {
    kind: 'release_form_asked',
    actor: me.email,
    request: r ? { id: r.id, ref: r.ref, title: r.title } : { id: 0, ref: '', title: 'Media release form' },
    actionNeeded: true,
    subject: `${who} needs the current media release form`,
    text: `${who} needs the current media release form for a marketing request${r ? ` (${r.ref})` : ''}. Reply to them with it, or add it to the portal under People & routing → Media release forms.`,
    cta: 'Open the portal',
    link: '/',
  });
  return json({ ok: true, contact: { email: contact, name: (await namesFor(env, [contact]))[contact] } });
}

export async function saveOpsContact(env: Env, me: Me, request: Request) {
  if (!isAdmin(me)) fail(403, 'Only owners and admins choose the Operations contact.');
  const b = await body(request);
  const email = b.email ? String(b.email).trim().toLowerCase() : '';
  if (email && (!isEmail(email) || !allowedDomain(env, email))) fail(400, 'Choose a person or team address at Yondr.');
  if (email) {
    await ensureUser(env, email, me.email);
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('release_ops_contact', ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
      .bind(email, me.email, now())
      .run();
  } else await env.DB.prepare("DELETE FROM settings WHERE key = 'release_ops_contact'").run();
  // `note`: why (kept in the audit log), e.g. "Owner's request", as in Process.
  await audit(env, me.email, 'release_ops_contact', email || null, str(b.note, 200) ? { note: str(b.note, 200) } : {});
  return listTemplates(env, me);
}

/** Open requests that need a release (legacy in-flight ones included), for leads and admins. */
export async function releaseQueue(env: Env, me: Me) {
  if (!isLead(me)) fail(403, 'Only marketing leads and admins can see this.');
  const { results } = await env.DB.prepare(
    `SELECT id, ref, title, type_id, status, requester_email, assignee_email, release_state, release_required, release_none_reason, updated_at
       FROM requests WHERE release_state IS NOT NULL AND status NOT IN ('draft', 'completed', 'cancelled')
      ORDER BY CASE release_state WHEN 'uploaded' THEN 0 WHEN 'changes' THEN 1 WHEN 'needed' THEN 2 WHEN 'none' THEN 3 ELSE 4 END, updated_at DESC
      LIMIT 200`,
  ).all<any>();
  const names = await namesFor(
    env,
    results.flatMap((r) => [r.requester_email, r.assignee_email]),
  );
  return json({
    items: results.map((r) => ({
      ...r,
      type_name: TYPE_BY_ID[r.type_id]?.name || r.type_id,
      label: RELEASE_STATES[r.release_state as keyof typeof RELEASE_STATES]?.label || r.release_state,
      legacy: r.release_required == null,
    })),
    names,
  });
}
