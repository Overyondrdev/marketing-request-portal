// App-wide state: who is signed in, the people directory and the catalog's live settings. Loaded once, refreshed
// on demand. Views import { store } and call the loaders they need.

import { api } from './api.js';
import { atLeast, DEFAULT_PROCESS, skipsApproval } from '../shared/workflow.js';

export const store = {
  me: null,
  counts: { approvals: 0, final_review: 0, unread: 0, unassigned: 0 },
  emailEnabled: false,
  people: null,
  settings: null,
  usual: {},
  profile: null,
  // Process settings (PROCESS_SETTINGS in shared/workflow.js), from /api/me.
  process: null,
};

export async function loadMe() {
  const d = await api.get('/api/me');
  store.me = d.me;
  store.counts = d.counts;
  store.emailEnabled = d.email_enabled;
  store.process = d.process || null;
  store.profile = d.profile || null; // src/lib/profile.ts: the directory's values, or the person's own
  return d.me;
}
export async function loadPeople(force = false) {
  if (!store.people || force) store.people = (await api.get('/api/people')).people;
  return store.people;
}
export async function loadSettings(force = false) {
  if (!store.settings || force) {
    const d = await api.get('/api/catalog');
    store.settings = d.settings;
    store.usual = d.usual || {}; // typical working days per type, from delivered requests (only with 3+)
  }
  return store.settings;
}
export const isMarketing = () => atLeast(store.me?.role, 'marketing');
export const isLead = () => atLeast(store.me?.role, 'lead');
export const isAdmin = () => atLeast(store.me?.role, 'admin');
/** Do my own requests skip approval (a lead or admin, while the process setting allows it)? */
export const skipsMyApproval = () => !!store.me && skipsApproval(store.me, store.process || DEFAULT_PROCESS);
/** Can this person (a /api/people entry) be chosen as an approver? The Worker checks it again. */
export const canApprove = (p) => !!p && (p.is_approver || atLeast(p.role, 'lead'));
/** Names for every known person, for nameOf(). */
export function peopleNames() {
  const out = {};
  for (const p of store.people || []) out[p.email] = p.name;
  return out;
}
