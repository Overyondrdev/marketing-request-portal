// The "Media release" section, shared by the brief (views/new.js) and the request page (views/request.js), the status
// chip, and the check ("Release verified" / "Needs a different release"). README "Media releases"; the rules are in
// shared/catalog.js (MEDIA_RELEASE_RULES) and shared/workflow.js (RELEASE_STATES, who may do what), enforced by the
// Worker (src/api/releases.ts). Signed releases hold personal data: they are listed only for people who may see them.

import { api, ApiError, sha256Of } from './api.js';
import { html, icon, toast, bytes, ago, nameOf, dialog } from './ui.js';
import { RELEASE_STATES } from '../shared/workflow.js';
import { RELEASE_FILE_ACCEPT, RELEASE_NONE_LABEL, RELEASE_FILE_TYPES } from '../shared/catalog.js';

export const MAX_RELEASE = 25 * 1024 * 1024;
const CONFIRM_TEXT = 'I confirm these are signed by everyone who appears (or their parent or guardian).';

let formsCache = null;
/** The official release forms and the Operations contact (cached for the page's life; `fresh` asks again). */
export async function loadReleaseForms(fresh = false) {
  if (!formsCache || fresh)
    formsCache = api.get('/api/release-templates').catch(() => ({ templates: [], ops_contact: null, can_manage: false }));
  return formsCache;
}

/** "Media release: needed / uploaded – awaiting check / verified …" as a badge, or '' when none is needed. */
export function releaseChip(state, { short = false } = {}) {
  const s = state && RELEASE_STATES[state];
  if (!s) return '';
  return html`<span class="badge t-${s.tone} rel-chip" title="${s.label}">${icon('camera', 14)}${short ? s.short : s.label}</span>`;
}

function uploadOne(ref, file, sha) {
  return fetch(`/api/requests/${encodeURIComponent(ref)}/releases?name=${encodeURIComponent(file.name)}${sha ? `&sha256=${sha}` : ''}`, {
    method: 'PUT',
    headers: { 'x-requested-with': 'mrp', 'content-type': file.type || 'application/octet-stream' },
    body: file,
    credentials: 'same-origin',
  }).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || 'The upload failed.', data);
    return data;
  });
}
const okType = (f) =>
  RELEASE_FILE_TYPES.includes(f.type) || (!f.type && /\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(f.name)) || /\.(heic|heif)$/i.test(f.name);

/**
 * The section's state and behaviour. `get()` returns the request payload (GET /api/requests/:ref shape) as it is now;
 * `set(payload)` hands back the new one after a change (the view re-renders); `names` resolves people's names.
 * @param {{ ref: string, get: () => any, set: (d: any) => void, names?: () => Record<string,string>, me: () => any,
 *   rerender?: () => void, before?: () => Promise<void> }} o
 */
export function releaseSection(o) {
  const st = { uploads: [], forms: null, noneDraft: null, asking: false, asked: false };
  loadReleaseForms().then((f) => {
    st.forms = f;
    o.rerender?.();
  });
  const rel = () => o.get().release || {};
  const name = (e) => nameOf(e, o.names ? o.names() : {});

  function formsHtml(r) {
    const f = st.forms;
    if (!f) return html`<p class="small muted">Loading the release forms…</p>`;
    const chosen = new Set(r.templates || []);
    const offered = f.templates.filter((t) => t.active); // admins also get the switched-off ones
    if (!offered.length)
      return html`<div class="rel-noforms">
        <p>
          ${icon('info', 18)}<span
            >Ask the Operations team for the current media release
            form.${f.ops_contact ? '' : ' Then upload the signed copies below.'}</span
          >
        </p>
        ${
          f.ops_contact
            ? html`<button type="button" class="btn sm" data-rel-ask ${st.asked ? 'disabled' : ''}>
                ${icon('mail', 16)}${st.asked ? 'Asked: they’ll send it to you' : 'Ask the Operations team'}
              </button>`
            : ''
        }
        ${
          f.can_manage
            ? html`<p class="small rel-setup">
                ${icon('settings', 16)}<span
                  >No release forms are set up yet.
                  <a href="/admin/releases" data-link>Upload them in People &amp; routing → Media release forms</a> so requesters can
                  download them here.</span
                >
              </p>`
            : ''
        }
      </div>`;
    return html`<fieldset class="rel-forms">
      <legend class="small">
        <strong>Which form applies?</strong> <span class="muted">Tick each one you used, and download any you still need.</span>
      </legend>
      <ul>
        ${offered.map(
          (t) =>
            html`<li class="rel-form">
              <label class="check">
                <input type="checkbox" data-rel-template="${t.id}" ${chosen.has(t.id) ? 'checked' : ''} ${r.can_edit ? '' : 'disabled'} />
                <span><strong>${t.title}</strong>${t.note ? html`<span class="small muted">${t.note}</span>` : ''}</span>
              </label>
              <a class="btn sm ghost" href="/api/release-templates/${t.id}" download aria-label="Download the ${t.title} form"
                >${icon('download', 16)}Download</a
              >
            </li>`,
        )}
      </ul>
    </fieldset>`;
  }

  function filesHtml(r) {
    if (!r.files)
      return html`<p class="small muted">
        ${r.count ? `${r.count} signed release${r.count > 1 ? 's' : ''} added.` : 'No signed releases yet.'} Only the people working on this
        request can open them.
      </p>`;
    return html`<ul class="rel-files" data-rel-files>
      ${r.files.map(
        (f) =>
          html`<li class="rel-file">
            <span class="thumb ico">${icon('file', 20)}</span>
            <span class="file-txt"
              ><a href="/api/releases/${f.id}?inline=1" target="_blank" rel="noopener">${f.name}</a
              ><span class="tiny muted">${bytes(f.size)} · added by ${name(f.uploaded_by)} ${ago(f.created_at)}</span></span
            >
            ${
              r.can_edit && (f.uploaded_by === o.me().email || r.can_check)
                ? html`<button type="button" class="icon-btn" data-rel-del="${f.id}" aria-label="Remove ${f.name}">
                    ${icon('trash', 18)}
                  </button>`
                : ''
            }
          </li>`,
      )}
      ${st.uploads.map(
        (u) =>
          html`<li class="rel-file upload ${u.error ? 'failed' : ''}">
            ${icon(u.error ? 'alert' : 'upload', 18)}<span class="up-name">${u.name}</span
            ><span class="small ${u.error ? 'bad-text' : 'muted'}">${u.error || 'Uploading…'}</span>
          </li>`,
      )}
    </ul>`;
  }

  /** The section. `error`: the brief's error for it (submit blocked). */
  function render({ error = '', heading = 'h3' } = {}) {
    const r = rel();
    if (!r.needed) return '';
    const none = st.noneDraft !== null ? st.noneDraft.on : r.none;
    const reason = st.noneDraft !== null ? st.noneDraft.reason : r.none_reason || '';
    const review = r.review;
    const H = heading === 'h2' ? (t) => html`<h2 id="h-release">${t}</h2>` : (t) => html`<h3 id="h-release">${t}</h3>`;
    return html`<section class="rel ${error ? 'has-error' : ''}" id="media-release" data-field="media_release" aria-labelledby="h-release">
      <div class="rel-head">${H('Media release')} ${releaseChip(r.state)}</div>
      <p class="small">
        ${r.why ? html`<strong>${r.why}</strong>: ` : ''}everyone who appears signs a media release before the work starts. The marketing
        team checks it’s the right
        one.${r.legacy ? ' This request started before releases were required, so work carries on; please add it when you can.' : ''}
      </p>
      <p class="error-text" id="e-media_release" role="alert" ${error ? '' : 'hidden'}>${icon('alert', 16)}<span>${error}</span></p>
      ${
        review?.decision === 'changes'
          ? html`<div class="rel-review bad" role="status">
              ${icon('alert', 18)}
              <div>
                <p><strong>Needs a different release.</strong> ${name(review.by)} checked it ${ago(review.at)}:</p>
                ${review.note ? html`<blockquote class="rq-pre">${review.note}</blockquote>` : ''}
              </div>
            </div>`
          : review?.decision === 'verified' && r.state === 'verified'
            ? html`<p class="rel-review ok small" role="status">
                ${icon('checkCircle', 18)}<span>Verified by ${name(review.by)} ${ago(review.at)}.</span>
              </p>`
            : ''
      }
      ${
        r.can_edit
          ? html`<div class="rel-mode" role="radiogroup" aria-label="Who appears">
              <label class="check"
                ><input type="radio" name="rel-mode" value="releases" data-rel-mode ${none ? '' : 'checked'} /><span
                  >People appear: I’ll add their signed releases</span
                ></label
              >
              <label class="check"
                ><input type="radio" name="rel-mode" value="none" data-rel-mode ${none ? 'checked' : ''} /><span
                  >${RELEASE_NONE_LABEL}</span
                ></label
              >
            </div>`
          : r.none
            ? html`<p class="rel-none-flag">
                ${icon('flag', 16)}<span><strong>${RELEASE_NONE_LABEL}</strong>${r.none_reason ? html`: “${r.none_reason}”` : ''}</span>
              </p>`
            : ''
      }
      ${
        none && r.can_edit
          ? html`<div class="field">
              <label class="label" for="rel-none-reason">Why is no release needed?<span class="req" aria-hidden="true"> *</span></label>
              <input
                class="input"
                id="rel-none-reason"
                data-rel-none-reason
                maxlength="300"
                value="${reason}"
                placeholder="e.g. Product only on a plain background; no people or private places"
                aria-describedby="rel-none-hint"
              />
              <p class="hint" id="rel-none-hint">Your approver and the marketing team see this choice.</p>
            </div>`
          : ''
      }
      ${
        !none
          ? html`${formsHtml(r)}
              <div class="rel-upload">
                <p class="small">
                  <strong>Signed releases</strong> <span class="muted">PDF or a photo of each signed page, up to 25 MB.</span>
                </p>
                ${filesHtml(r)}
                ${
                  r.can_edit
                    ? html`<label class="dropzone sm" for="rel-files">
                          <input
                            id="rel-files"
                            type="file"
                            multiple
                            accept="${RELEASE_FILE_ACCEPT}"
                            class="visually-hidden"
                            data-rel-input
                          />
                          <span class="dz-ico">${icon('upload', 22)}</span>
                          <strong>Upload signed releases, or <span class="u">browse</span></strong>
                        </label>
                        <label class="check rel-confirm">
                          <input type="checkbox" data-rel-confirm ${r.confirmed_at ? 'checked' : ''} aria-describedby="e-media_release" />
                          <span>${CONFIRM_TEXT}</span>
                        </label>`
                    : r.confirmed_at
                      ? html`<p class="small muted">
                          ${icon('check', 14)} The requester confirmed these are signed by everyone who appears.
                        </p>`
                      : ''
                }
              </div>`
          : ''
      }
      ${r.can_check ? checkHtml(r) : ''}
    </section>`;
  }

  // The check, for a marketing lead or admin, or the assignee.
  function checkHtml(r) {
    const can = r.state === 'uploaded' || r.state === 'verified' || r.state === 'none' || (r.state === 'changes' && (r.count || r.none));
    if (!can) return html`<div class="rel-check muted small">Nothing to check yet: the requester hasn’t added a release.</div>`;
    return html`<div class="rel-check" data-rel-check>
      <p class="small">
        <strong>Check the release.</strong> Is it the right form, signed for everyone who appears? Work can’t start until it’s verified.
      </p>
      <div class="btn-row">
        ${
          r.state !== 'verified' && r.count && r.confirmed_at
            ? html`<button type="button" class="btn sm primary" data-rel-decide="verified">
                ${icon('checkCircle', 16)}Release verified
              </button>`
            : ''
        }
        ${
          r.state !== 'changes'
            ? html`<button type="button" class="btn sm" data-rel-decide="changes">${icon('refresh', 16)}Needs a different release</button>`
            : ''
        }
      </div>
    </div>`;
  }

  async function patch(body) {
    try {
      await o.before?.();
      o.set(await api.patch(`/api/requests/${encodeURIComponent(o.ref)}/release`, body));
      return true;
    } catch (e) {
      toast(e.message, { error: true });
      return false;
    }
  }
  async function addFiles(list) {
    await o.before?.();
    for (const file of list) {
      if (!okType(file)) {
        toast(`“${file.name}”: upload a PDF or a photo (JPG, PNG, WebP or HEIC).`, { error: true, timeout: 8000 });
        continue;
      }
      if (file.size > MAX_RELEASE) {
        toast(`“${file.name}” is over 25 MB.`, { error: true });
        continue;
      }
      const u = { name: file.name, error: '' };
      st.uploads.push(u);
      o.rerender?.();
      try {
        const d = await uploadOne(o.ref, file, await sha256Of(file));
        st.uploads = st.uploads.filter((x) => x !== u);
        o.set(d);
      } catch (e) {
        u.error = e.message;
        o.rerender?.();
        setTimeout(() => {
          st.uploads = st.uploads.filter((x) => x !== u);
          o.rerender?.();
        }, 8000);
      }
    }
  }
  async function decide(decision) {
    let note = '';
    if (decision === 'changes') {
      const v = await dialog({
        title: 'Needs a different release',
        text: 'Tell the requester which release is needed and why. They get it as a to-do, and work stays paused until it’s verified.',
        body: html`<label class="label" for="rel-note">Note to the requester</label>
          <textarea
            class="textarea"
            id="rel-note"
            name="note"
            rows="4"
            maxlength="2000"
            required
            placeholder="e.g. Two students appear: we need the parent release for each of them."
          ></textarea>`,
        confirm: 'Send to the requester',
      });
      if (!v) return;
      note = v.note;
    } else {
      const v = await dialog({
        title: 'Release verified',
        text: 'You checked the signed releases: the right forms, signed for everyone who appears. Work can then start.',
        body: html`<label class="label" for="rel-note">Note <span class="opt">Optional</span></label>
          <input class="input" id="rel-note" name="note" maxlength="2000" />`,
        confirm: 'Mark verified',
      });
      if (!v) return;
      note = v.note || '';
    }
    try {
      o.set(await api.post(`/api/requests/${encodeURIComponent(o.ref)}/release/check`, { decision, note }));
      toast(decision === 'verified' ? 'Release verified. Work can start.' : 'Sent back to the requester.');
    } catch (e) {
      toast(e.message, { error: true });
    }
  }

  /** Delegated events on a container that outlives re-renders (the brief's form, the request page's main). */
  function wire(root) {
    root.addEventListener('change', async (e) => {
      const t = e.target;
      if (!(t instanceof HTMLElement) || !t.closest('#media-release')) return;
      if (t.matches('[data-rel-input]')) {
        const files = [...(t.files || [])];
        t.value = '';
        if (st.noneDraft) st.noneDraft = null;
        await addFiles(files);
      } else if (t.matches('[data-rel-confirm]')) await patch({ confirmed: t.checked });
      else if (t.matches('[data-rel-template]')) {
        const ids = [...root.querySelectorAll('[data-rel-template]:checked')].map((x) => x.dataset.relTemplate);
        await patch({ templates: ids });
      } else if (t.matches('[data-rel-mode]')) {
        const r = rel();
        if (t.value === 'none') {
          st.noneDraft = { on: true, reason: r.none_reason || '' };
          o.rerender?.();
          root.querySelector('#rel-none-reason')?.focus();
        } else {
          st.noneDraft = null;
          if (r.none) await patch({ none: false });
          else o.rerender?.();
        }
      } else if (t.matches('[data-rel-none-reason]')) {
        const reason = t.value.trim();
        if (reason.length < 3) return;
        if (await patch({ none: true, none_reason: reason })) st.noneDraft = null;
      }
    });
    root.addEventListener('input', (e) => {
      const t = e.target;
      if (t instanceof HTMLElement && t.matches('[data-rel-none-reason]') && st.noneDraft) st.noneDraft.reason = t.value;
    });
    root.addEventListener('click', async (e) => {
      const b = e.target instanceof Element ? e.target.closest('[data-rel-del],[data-rel-decide],[data-rel-ask]') : null;
      if (!b || !b.closest('#media-release')) return;
      if (b.dataset.relDel) {
        try {
          o.set(await api.del(`/api/releases/${b.dataset.relDel}`));
        } catch (err) {
          toast(err.message, { error: true });
        }
      } else if (b.dataset.relDecide) await decide(b.dataset.relDecide);
      else if (b.hasAttribute('data-rel-ask')) {
        b.disabled = true;
        try {
          const d = await api.post('/api/release-templates/ask', { ref: o.ref });
          st.asked = true;
          toast(`${d.contact?.name || 'The Operations team'} has been asked for the current media release form.`);
        } catch (err) {
          if (err.status === 429) st.asked = true;
          toast(err.message, { error: err.status !== 429 });
        }
        o.rerender?.();
      }
    });
  }

  /** Is the section complete enough to submit? '' or the reason (the Worker checks the same at submit). */
  function problem() {
    const r = rel();
    if (!r.needed) return '';
    if (r.none) return '';
    if (r.review?.decision === 'changes')
      return 'The marketing team asked for a different media release. Upload the right one before you submit.';
    if (!r.count) return 'Upload the signed media release, or choose “No identifiable people or private locations” and say why.';
    if (!r.confirmed_at) return 'Confirm the releases are signed by everyone who appears.';
    return '';
  }

  return { render, wire, problem, state: st };
}
