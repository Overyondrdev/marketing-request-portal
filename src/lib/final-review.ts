// Final review, the hourly run (wrangler.jsonc cron FINAL_REVIEW_CRON; README "Final review"):
//   1. Close the veto windows that are due: each request still in final review becomes approved, and what follows a
//      normal approval runs (the requester is told, routing to the default assignee or the queue, Yondr Tasks).
//   2. The daily email: on a working day, at or after the send hour in the settings' time zone, each final reviewer gets
//      one email (once per day: final_review_digests) listing the requests waiting for them, but only on days with any.
// The window maths is in public/js/shared/final-review.js. A Worker cron runs in UTC: every local time is worked out
// with the time zone (DST included), so the hourly run is right all year.

import { TYPE_BY_ID } from '../../public/js/shared/catalog.js';
import { closesFrom, digestDayAt, finalReviewConfig, localParts } from '../../public/js/shared/final-review.js';
import { finalApprovalSteps } from '../api/requests';
import { now } from './http';
import { notify, type DigestItem } from './notify';
import { directoryPhotos } from './profile';
import { effective, logEvent, processConfig, typeSettings, withStatus, type Req } from './requests';
import { quietly } from './resilience';
import { namesFor } from './users';

/** The hourly cron (UTC). Every hour, so any send or close hour in any time zone is on time. */
export const FINAL_REVIEW_CRON = '0 * * * *';

export async function finalReviewRun(env: Env, ctx: ExecutionContext | undefined, at = new Date()) {
  const cfg = finalReviewConfig(await processConfig(env));
  // Windows close even if the reviewers were removed since: those requests were approved by their managers.
  const closed = await closeWindows(env, ctx, at);
  const sent = cfg.on ? await sendDigests(env, ctx, cfg, at) : 0;
  console.log(`final review: ${closed} approved at the window, ${sent} daily emails`);
  return { closed, sent };
}

/** Approve every request whose window has closed without a veto. Returns how many. */
export async function closeWindows(env: Env, ctx: ExecutionContext | undefined, at = new Date()) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM requests WHERE status = 'pending_approval' AND final_review = 'review' AND final_review_closes_at <= ?
     ORDER BY final_review_closes_at LIMIT 200`,
  )
    .bind(at.toISOString())
    .all<Req>();
  const types = await typeSettings(env);
  let n = 0;
  for (const row of results) {
    try {
      const ts = now();
      // Only if it is still in final review (a veto or Approve now a moment ago wins).
      const res = await env.DB.prepare(
        `UPDATE requests SET status = 'approved', final_review = 'approved', approved_at = ?, final_decided_by = 'system',
           final_decided_at = ?, updated_at = ? WHERE id = ? AND status = 'pending_approval' AND final_review = 'review'`,
      )
        .bind(ts, ts, ts, row.id)
        .run();
      if (!res.meta.changes) continue;
      n++;
      const r = withStatus({ ...row, status: 'approved', final_review: 'approved', approved_at: ts }) as Req;
      await logEvent(env, r, 'system', 'final_approved', 'final_review', 'approved', { closes_at: row.final_review_closes_at });
      const rq = { id: r.id, ref: r.ref, title: r.title, type_name: TYPE_BY_ID[r.type_id]?.name };
      const assignee = effective(r.type_id, types[r.type_id]).defaultAssignee;
      for (const step of finalApprovalSteps(env, ctx, 'system', r, assignee, rq)) await quietly('final approval', step);
    } catch (e) {
      console.error('final review close failed', row.ref, String((e as Error)?.message || e));
    }
  }
  return n;
}

/** A short line about what the brief asks for, for the email. */
function summaryOf(r: Req) {
  let brief: Record<string, unknown> = {};
  try {
    brief = JSON.parse(r.brief || '{}');
  } catch {}
  const text = [brief.objective, brief.content_idea, brief.key_message, brief.details].find((v) => typeof v === 'string' && v.trim());
  const s = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > 200 ? s.slice(0, 199) + '…' : s;
}
const longDue = (ymd: string | null) =>
  ymd
    ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
    : '';

/** The daily emails, if one is due now. Returns how many were sent. */
export async function sendDigests(env: Env, ctx: ExecutionContext | undefined, cfg: ReturnType<typeof finalReviewConfig>, at = new Date()) {
  const day = digestDayAt(at, cfg);
  if (!day) return 0;
  const { results } = await env.DB.prepare(
    `SELECT * FROM requests WHERE status = 'pending_approval' AND final_review = 'review' AND final_review_day <= ?
       AND final_review_closes_at > ? ORDER BY final_review_closes_at, final_review_at LIMIT 100`,
  )
    .bind(day, at.toISOString())
    .all<Req>();
  if (!results.length) return 0; // only on days with requests waiting
  const names = await namesFor(
    env,
    results.flatMap((r) => [r.requester_email, r.final_review_by]),
  );
  const photos = await directoryPhotos(env, [...new Set(results.map((r) => r.requester_email))]);
  let sent = 0;
  for (const reviewer of cfg.reviewers) {
    // Their own requests aren't theirs to veto (they are approved at the window like anyone's).
    const mine = results.filter((r) => r.requester_email !== reviewer);
    if (!mine.length) continue;
    const claimed = await env.DB.prepare('INSERT OR IGNORE INTO final_review_digests (email, day, count, sent_at) VALUES (?, ?, ?, ?)')
      .bind(reviewer, day, mine.length, now())
      .run();
    if (!claimed.meta.changes) continue; // already sent today
    const by = closesFrom(mine[0].final_review_closes_at!, day, cfg.timezone);
    const today = mine.every((r) => localParts(r.final_review_at!, cfg.timezone).ymd === day);
    const count = `${mine.length} marketing request${mine.length === 1 ? '' : 's'}`;
    const items: DigestItem[] = mine.map((r) => ({
      ref: r.ref,
      title: r.title || 'Marketing request',
      requester: names[r.requester_email] || r.requester_email,
      photo: photos[r.requester_email] || '',
      manager: (r.final_review_by && names[r.final_review_by]) || 'their manager',
      type: TYPE_BY_ID[r.type_id]?.name || r.type_id,
      due: longDue(r.due_date),
      summary: summaryOf(r),
      // Veto opens the request page with the veto dialog (sign-in first); nothing changes until they confirm it there.
      links: [
        { label: 'Open', path: `/requests/${r.ref}`, primary: true },
        { label: 'Veto', path: `/requests/${r.ref}?veto=1` },
      ],
    }));
    await notify(env, ctx, [reviewer], {
      kind: 'final_review_digest',
      actor: 'system',
      request: { id: 0, ref: '', title: `Final review: ${count}` },
      actionNeeded: true,
      subject: `${count} ${today ? 'approved today' : 'approved by managers'}: veto by ${by}`,
      text: `${mine.length === 1 ? 'This request was' : 'These requests were'} approved by ${mine.length === 1 ? 'a manager' : 'managers'}. Each goes to the marketing team at ${by} unless you veto it.`,
      items,
      cta: 'Open the final review queue',
      link: '/approvals?view=final',
      footer:
        'You get this because you are a final reviewer for marketing requests. An admin changes final reviewers in People & routing → Process.',
    });
    sent++;
  }
  return sent;
}
