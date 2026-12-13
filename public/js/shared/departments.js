// A person's vertical and department, worked out from what Yondr already knows (owner, 13 Dec 2026: "We should know
// what vertical someone is in automatically and it's not a selection. We already have Department. We have the 4
// verticals and we simply add a separate selection for anyone that doesn't fit those 4 and call it Inside Team. Keep
// the current selection for departments the same and make it auto populate based on what we know of the user").
// Shared by the page and the Worker; pure.
//
//   Vertical    automatic, not a choice: Education, Entertainment, Commercial, Special Events, or Inside Team when
//               none of the four fits confidently. The person sees it read-only and can suggest a correction; admins
//               and owners can set it in People & routing. Routing is unchanged: Approver by vertical for the four,
//               the manager for Inside Team (it is not in VERTICALS).
//   Department  still the person's selection, from the same list as before (DEPARTMENTS), pre-filled from what we know.
//
// What we know, strongest first: a stored value (users.vertical / users.department) chosen by the person (department
// only), an admin, or an import; then the directory's Team column (via aliases); then the job title; then the reporting
// line (the nearest manager whose value is known). Who chose a stored value is in users.vertical_source /
// users.department_source (DEPARTMENT_SOURCES); a value from the directory never replaces one a person, an admin or an
// import chose.
//
// The rules are data: owners and admins edit the title words and other names in People & routing → Vertical and
// department rules (setting `profile_rules`, audited). DEFAULT_RULES applies until then; it was drawn from the job
// titles in the Yondr Team Contact List (Dec 2026).
//   titles   words in a job title. The longest matching word wins; a tie between two names means "not sure" and nothing
//            is filled in from the title. "=word" matches the whole title only. A word starting with a letter counts at
//            the start of the title or after a non-letter.
//   aliases  other names (a sub-team, the directory's Team column, an import's cell).

import { DEPARTMENTS, VERTICALS } from './catalog.js';

export const INSIDE_TEAM = 'Inside Team';
/** What a person's vertical can be. */
export const PERSON_VERTICALS = [...VERTICALS, INSIDE_TEAM];
/** Departments whose people don't pass their department on to the people who report to them. */
export const NO_INHERIT = ['Executive', 'Other'];

/** @typedef {{ titles: string[], aliases: string[] }} Rule */
/** @typedef {{ verticals: Record<string, Rule>, departments: Record<string, Rule> }} Rules */

/** @type {Rules} */
export const DEFAULT_RULES = {
  verticals: {
    Education: { titles: ['education', 'school success'], aliases: [] },
    Entertainment: { titles: ['entertainment', 'tours & talent', 'show operations'], aliases: ['Tours & Talent', 'Show Operations'] },
    Commercial: { titles: [', commercial'], aliases: [] },
    'Special Events': { titles: ['private events', 'special events'], aliases: ['Private Events'] },
    [INSIDE_TEAM]: { titles: [], aliases: ['Inside', 'Operational', 'None'] },
  },
  departments: {
    Sales: {
      titles: [
        'sales',
        'sales operations',
        'revenue operations',
        'national account',
        'national acount',
        'account executive',
        'business development',
      ],
      aliases: ['Revenue Operations', 'Sales Enablement', 'Sales Operations'],
    },
    'Account Relations': { titles: ['account manager'], aliases: ['Account Management'] },
    Partnerships: { titles: ['strategic partnership'], aliases: ['Strategic Partnerships'] },
    'Customer Success': { titles: ['partner success', 'school success'], aliases: ['Partner Success'] },
    Operations: {
      titles: ['operations', 'logistics', 'supply chain', 'order services', 'demand planning', 'program management'],
      aliases: ['Logistics', 'Supply Chain', 'Show Operations'],
    },
    Product: { titles: ['product', 'engineer', 'industrial design', 'innovation'], aliases: ['Product & Innovation', 'Engineering'] },
    'Policy & Government Affairs': {
      titles: ['external affairs', 'government affairs', 'policy'],
      aliases: ['External Affairs', 'Government Affairs'],
    },
    People: { titles: ['people', 'hr generalist', 'talent acquisition', 'human resources'], aliases: ['HR', 'Human Resources'] },
    Finance: {
      titles: ['finance', 'financial', 'accountant', 'accounting', 'accounts payable', 'accounts receivable'],
      aliases: ['Accounting', 'Sales Finance'],
    },
    Executive: { titles: ['chief', '=president', 'executive advisor'], aliases: ['Leadership'] },
    Marketing: {
      titles: ['marketing', 'product marketing', 'demand generation', 'brand'],
      aliases: ['Brand', 'Growth Marketing', 'Product Marketing'],
    },
    Other: { titles: [], aliases: [] },
  },
};

/** Who chose a stored value, strongest first (manual > admin > import > directory). The person never chooses a vertical. */
export const DEPARTMENT_SOURCES = ['you', 'admin', 'import', 'directory'];
/** A stored value with no recorded source predates sources (Dec 2026): it counts as an admin's choice. */
export const rankOf = (/** @type {string | null | undefined} */ source) => {
  const i = DEPARTMENT_SOURCES.indexOf(source || 'admin');
  return i < 0 ? 1 : i;
};
/** May a value from `source` replace what is stored? An empty slot takes anything; otherwise an equal or stronger source. */
export const mayReplace = (
  /** @type {string} */ source,
  /** @type {string | null | undefined} */ stored,
  /** @type {string | null | undefined} */ storedSource,
) => !stored || rankOf(source) <= rankOf(storedSource);
/** Is a stored value something a person decided (not filled in from the directory)? */
export const decided = (/** @type {string | null | undefined} */ stored, /** @type {string | null | undefined} */ source) =>
  !!stored && source !== 'directory';

const s = (v, max = 60) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const low = (v) => s(v, 200).toLowerCase();
const words = (v, max) =>
  [...new Set((Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => s(x, 60)).filter(Boolean))].slice(0, max);

/**
 * Rules from the stored setting (or an admin's edit), cleaned: the names are fixed (PERSON_VERTICALS, DEPARTMENTS);
 * only their title words and other names change. Throws an Error with a plain message when something can't be used.
 * @param {any} v
 * @returns {Rules}
 */
export function cleanRules(v) {
  if (!v || typeof v !== 'object') throw new Error('Send the rules for verticals and departments.');
  /** @type {Rules} */
  const out = { verticals: {}, departments: {} };
  for (const [group, names] of /** @type {const} */ ([
    ['verticals', PERSON_VERTICALS],
    ['departments', DEPARTMENTS],
  ])) {
    const given = v[group] && typeof v[group] === 'object' ? v[group] : {};
    for (const k of Object.keys(given))
      if (!names.includes(k)) throw new Error(`“${k}” isn’t one of the ${group}. The names themselves can’t change here.`);
    const taken = new Map();
    for (const name of names) {
      const r = given[name] || DEFAULT_RULES[group][name] || { titles: [], aliases: [] };
      const rule = {
        titles: words(r.titles, 30).map((t) => t.toLowerCase()),
        aliases: words(r.aliases, 12).filter((a) => a.toLowerCase() !== name.toLowerCase()),
      };
      for (const n of [name, ...rule.aliases]) {
        const k = n.toLowerCase();
        if (taken.has(k)) throw new Error(`“${n}” is used for both ${taken.get(k)} and ${name}. Keep it in one.`);
        taken.set(k, name);
      }
      out[group][name] = rule;
    }
  }
  return out;
}

/** The rules in force: the stored setting when usable, the defaults otherwise. Never throws. */
export function rulesOf(/** @type {any} */ stored) {
  try {
    return stored ? cleanRules(typeof stored === 'string' ? JSON.parse(stored) : stored) : DEFAULT_RULES;
  } catch {
    return DEFAULT_RULES;
  }
}

/**
 * A name or another name → the vertical's or department's name, or '' when it isn't one. Case doesn't matter.
 * @param {Record<string, Rule>} group  rules.verticals or rules.departments
 * @param {string | null | undefined} value
 */
export function canonical(group, value) {
  const k = low(value);
  if (!k) return '';
  const names = Object.keys(group);
  return names.find((n) => n.toLowerCase() === k) || names.find((n) => (group[n].aliases || []).some((a) => a.toLowerCase() === k)) || '';
}

/** The name a job title points to in this group, or '' when none or more than one does as strongly (never a guess). */
export function fromTitle(/** @type {Record<string, Rule>} */ group, /** @type {string | null | undefined} */ title) {
  const t = low(title);
  if (!t) return '';
  let best = 0;
  /** @type {Set<string>} */
  let at = new Set();
  for (const [name, rule] of Object.entries(group))
    for (const w of rule.titles || []) {
      const exact = w.startsWith('=');
      const word = exact ? w.slice(1) : w;
      if (!word) continue;
      const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const hit = exact ? t === word : new RegExp(/^[a-z0-9]/.test(word) ? `(^|[^a-z])${esc}` : esc).test(t);
      if (!hit) continue;
      const len = exact ? 1000 : word.length;
      if (len > best) {
        best = len;
        at = new Set([name]);
      } else if (len === best) at.add(name);
    }
  return at.size === 1 ? [...at][0] : '';
}

/**
 * @typedef {{ email: string, title?: string | null, team?: string | null, manager?: string | null,
 *   vertical?: string | null, vertical_source?: string | null, department?: string | null, department_source?: string | null,
 *   dir_vertical?: string | null }} Known
 * @typedef {{ value: string, via: 'team' | 'title' | 'manager' | 'default', from?: string }} Inferred
 */

/**
 * What the directory says about each person's vertical and department, ignoring values filled in from the directory
 * before (so better rules or data flow through). Pure.
 *   vertical:   decided value → directory vertical/team → title → nearest manager's → Inside Team ('default')
 *   department: decided value → directory team → title → nearest manager's (not Executive/Other) → none
 * Only people without a decided value get an entry in each map.
 * @param {Rules} rules
 * @param {Known[]} people
 * @returns {{ vertical: Map<string, Inferred>, department: Map<string, Inferred> }}
 */
export function inferAll(rules, people) {
  const by = new Map(people.map((p) => [p.email, p]));
  const result = { vertical: new Map(), department: new Map() };
  for (const field of /** @type {const} */ (['vertical', 'department'])) {
    const group = field === 'vertical' ? rules.verticals : rules.departments;
    /** @type {Map<string, string>} */
    const own = new Map(); // known without looking at managers
    /** @type {Map<string, Inferred>} */
    const out = result[field];
    for (const p of people) {
      const stored = p[field];
      if (decided(stored, p[`${field}_source`])) {
        own.set(p.email, canonical(group, stored) || s(stored, 80));
        continue;
      }
      const team = canonical(group, field === 'vertical' ? p.dir_vertical || p.team : p.team);
      if (team) {
        own.set(p.email, team);
        out.set(p.email, { value: team, via: 'team' });
        continue;
      }
      const t = fromTitle(group, p.title);
      if (t) {
        own.set(p.email, t);
        out.set(p.email, { value: t, via: 'title' });
      }
    }
    const passes = (/** @type {string} */ v) => field === 'vertical' || !NO_INHERIT.includes(v);
    for (const p of people) {
      if (own.has(p.email)) continue;
      let m = p.manager || '';
      const seen = new Set([p.email]);
      for (let i = 0; m && i < 8 && !seen.has(m); i++) {
        seen.add(m);
        const known = own.get(m);
        if (known) {
          if (passes(known)) out.set(p.email, { value: known, via: 'manager', from: m });
          break;
        }
        m = by.get(m)?.manager || '';
      }
      if (field === 'vertical' && !out.has(p.email)) out.set(p.email, { value: INSIDE_TEAM, via: 'default' });
    }
  }
  return result;
}
