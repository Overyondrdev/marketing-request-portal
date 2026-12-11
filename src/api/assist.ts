// "Describe it in your own words": turn a paragraph the requester wrote into suggested answers for the brief.
//
// Rules (owner's): never invent facts. Suggestions only restructure what the person wrote; they are shown as
// suggestions and the person confirms or edits each one. Workers AI (binding AI, the same pattern as yondr-ops and
// yondr-feedback) does the restructuring when it is available; the Worker then drops anything that isn't a valid
// answer or isn't grounded in the text. Without AI (no binding, an error, or a reply we can't read) a simple local
// pass still suggests the goal, audiences, options named in the text and links. The brief works the same either way.

import { BASE_FIELDS, TYPE_BY_ID, fieldError } from '../../public/js/shared/catalog.js';
import { body, fail, json, str } from '../lib/http';
import type { Me } from '../lib/users';

export const ASSIST_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MAX_TEXT = 4000;
// Question kinds a paragraph can answer. Dates, money, addresses and toggles are left to the person.
const KINDS = new Set(['text', 'textarea', 'select', 'cards', 'multi', 'number', 'quantity', 'url', 'links']);

type Suggestion = { field: string; value: unknown };
type Field = any;

const STOP = new Set(
  'the and for with that this from have will what your about into their they them then than when where which while would could should there these those just some more most also only very much many make made need want like'.split(
    ' ',
  ),
);
const words = (s: string) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((w) => w.length > 3 && !STOP.has(w))
    .map((w) => (w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

// Label words too general to count as naming an option.
const WEAK = new Set([
  'please',
  'something',
  'else',
  'other',
  'only',
  'needs',
  'need',
  'work',
  'yes,',
  'part',
  'partly',
  'written',
  'it’s',
]);
const optOf = (o: any) => (typeof o === 'string' ? { value: o, label: o } : o);

/** Is this text answer made of the person's own words (at least 60% of its content words appear in what they wrote)? */
export function grounded(answer: string, source: string) {
  const src = new Set(words(source));
  const ws = words(answer);
  if (!ws.length) return false;
  return ws.filter((w) => src.has(w)).length / ws.length >= 0.6;
}

/** Does the text name this option (any content word of its label)? */
function mentions(option: { value: string; label: string }, source: string) {
  const src = new Set(words(source));
  return words(option.label).some((w) => src.has(w));
}

const URL_RE = /https?:\/\/[^\s<>"')]+/gi;

/** Keep only valid, grounded suggestions for questions that exist for this type. */
export function vet(fields: Field[], raw: Record<string, unknown>, source: string): Suggestion[] {
  const out: Suggestion[] = [];
  const urls = (source.match(URL_RE) || []).map((u) => u.replace(/[.,;:]+$/, ''));
  for (const f of fields) {
    if (!(f.id in raw) || !KINDS.has(f.type) || f.assist) continue;
    let v: any = raw[f.id];
    if (v === null || v === undefined || v === '') continue;
    switch (f.type) {
      case 'text':
      case 'textarea':
        if (typeof v !== 'string') continue;
        v = v.trim().slice(0, f.maxLength || 2000);
        if (!grounded(v, source)) continue;
        break;
      case 'select':
      case 'cards': {
        const o = (f.options || []).map(optOf).find((x: any) => x.value === v || x.label === v);
        if (!o || !mentions(o, source)) continue;
        v = o.value;
        break;
      }
      case 'multi': {
        const list = (Array.isArray(v) ? v : [v])
          .map((x) => (f.options || []).map(optOf).find((o: any) => o.value === x || o.label === x))
          .filter((o: any) => o && mentions(o, source))
          .map((o: any) => o.value);
        if (!list.length) continue;
        v = [...new Set(list)];
        break;
      }
      case 'number':
      case 'quantity': // only a number they wrote; never "Unknown" on their behalf
        v = Number(v);
        if (!Number.isFinite(v) || !new RegExp(`\\b${String(v).replace('.', '\\.')}\\b`).test(source.replace(/,/g, ''))) continue;
        break;
      case 'url':
        if (typeof v !== 'string' || !urls.includes(v.trim())) continue;
        v = v.trim();
        break;
      case 'links':
        v = (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter((x) => urls.includes(x));
        if (!v.length) continue;
        break;
    }
    if (fieldError({ ...f, required: false }, v)) continue;
    out.push({ field: f.id, value: v });
  }
  return out;
}

/** The no-AI suggestions: the goal from the text itself, options and audiences the text names, and its links. */
export function localSuggestions(fields: Field[], source: string): Suggestion[] {
  const raw: Record<string, unknown> = {};
  const text = source.trim();
  const has = (f: string) => fields.some((x) => x.id === f);
  if (has('objective') && text.length >= 30) raw.objective = text.slice(0, 2000);
  // Standalone words of the text ("back-to-school" is one word, so it doesn't name "Schools").
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const named = (label: string) =>
    words(label)
      .filter((w) => !WEAK.has(w))
      .some((w) => tokens.some((t) => t.startsWith(w) && t.length - w.length <= 3));
  for (const f of fields) {
    if (!['select', 'cards', 'multi'].includes(f.type)) continue;
    const hits = (f.options || []).map(optOf).filter((o: any) => o.value !== 'other' && named(o.label));
    if (!hits.length) continue;
    raw[f.id] = f.type === 'multi' ? hits.map((o: any) => o.value) : hits.length === 1 ? hits[0].value : undefined;
  }
  const urls = [...new Set((text.match(URL_RE) || []).map((u) => u.replace(/[.,;:]+$/, '')))];
  if (urls.length && has('reference_links')) raw.reference_links = urls.slice(0, 10);
  return vet(fields, raw, text);
}

function prompt(typeName: string, fields: Field[]) {
  const lines = fields
    .filter((f) => !f.assist && KINDS.has(f.type))
    .map((f) => {
      const opts = (f.options || []).map(optOf);
      const o = opts.length ? ` Options (use the value): ${opts.map((x: any) => `${x.value}="${x.label}"`).join('; ')}.` : '';
      const many = f.type === 'multi' ? ' Several allowed: a JSON array of values.' : '';
      return `- ${f.id} (${f.type}): ${f.label}${f.help ? ` (${f.help})` : ''}.${o}${many}`;
    });
  return `You help a Yondr employee fill in a marketing request brief for: ${typeName}.
They wrote a paragraph in their own words. Map ONLY what they wrote onto the questions below.
Rules:
- Never invent anything: no facts, numbers, names, dates, audiences or options they did not state or clearly imply.
- Reuse their own words. Tidy grammar, but do not add claims.
- Leave out every question the paragraph does not answer.
- "must_include" only for things they say must appear or must be avoided (logos, legal lines, names, "no prices").
- "title" is a short name for the request (max 8 words), from their words.
Reply with ONLY a JSON object: {"title": string, "answers": {"<question id>": <value>}}.

Questions:
${lines.join('\n')}`;
}

/** Ask Workers AI. Returns null when it isn't available or the reply can't be read (the caller falls back). */
async function askAi(env: Env, typeName: string, fields: Field[], text: string) {
  const ai = (env as any).AI;
  if (!ai) return null;
  try {
    const out: any = await ai.run(ASSIST_MODEL, {
      messages: [
        { role: 'system', content: prompt(typeName, fields) },
        { role: 'user', content: text },
      ],
      max_tokens: 900,
      temperature: 0,
    });
    const reply = typeof out === 'string' ? out : (out?.response ?? out?.choices?.[0]?.message?.content ?? '');
    const parsed =
      typeof reply === 'object'
        ? reply
        : JSON.parse(
            String(reply)
              .replace(/^[^{]*/, '')
              .replace(/[^}]*$/, ''),
          );
    if (!parsed || typeof parsed !== 'object') return null;
    return { title: str(parsed.title, 120), answers: parsed.answers && typeof parsed.answers === 'object' ? parsed.answers : {} };
  } catch (e) {
    console.warn('assist: Workers AI failed', (e as Error)?.message);
    return null;
  }
}

// A light per-isolate limit, so one person can't run up Workers AI use (20 suggestions per 10 minutes).
const recent = new Map<string, number[]>();
function limited(email: string) {
  const t = Date.now();
  const list = (recent.get(email) || []).filter((x) => t - x < 600_000);
  if (list.length >= 20) return true;
  list.push(t);
  recent.set(email, list);
  return false;
}

/** GET /api/assist: is Workers AI available here? */
export const assistStatus = (env: Env) => json({ ai: !!(env as any).AI });

/** POST /api/assist/brief { type_id, text, answers? } → { ai, title?, suggestions: [{ field, value }] } */
export async function assistBrief(env: Env, me: Me, request: Request) {
  const b = await body(request);
  const type = TYPE_BY_ID[str(b.type_id, 60)];
  if (!type) fail(400, 'Choose what you need first.');
  const text = str(b.text, MAX_TEXT);
  if (text.length < 15) fail(400, 'Write a sentence or two first.');
  // Every question of the type, follow-ups included (a paragraph can answer both "Printed" and how many); the page
  // shows a suggestion only once its question applies.
  // The text IS the "In your own words" answer (objective), so it is never suggested back; retired questions aren't asked.
  const fields: Field[] = [...BASE_FIELDS, ...type.fields].filter((f) => f.id !== 'objective' && !f.retired && !f.assist);
  let ai = false;
  let title = '';
  let suggestions: Suggestion[] = [];
  if (!limited(me.email)) {
    const res = await askAi(env, type.name, fields, text);
    if (res) {
      ai = true;
      suggestions = vet(fields, res.answers, text);
      // Which suggestions the checks dropped (question ids only, never the text), to tune the prompt.
      const dropped = Object.keys(res.answers).filter((k) => !suggestions.some((s) => s.field === k));
      if (dropped.length)
        console.log(`assist: ${type.id}: kept ${suggestions.map((s) => s.field).join(',') || 'none'}; dropped ${dropped.join(',')}`);
      if (res.title && grounded(res.title, text)) title = res.title;
    }
  }
  // Fill gaps the model left with the local pass (never overriding it), or do it all locally without AI.
  for (const s of localSuggestions(fields, text)) if (!suggestions.some((x) => x.field === s.field)) suggestions.push(s);
  return json({ ai, title, suggestions });
}
