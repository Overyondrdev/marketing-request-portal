// The fictional people who exist on STAGING only: the staging reset (src/lib/staging.ts) creates them with these roles,
// the test sign-in accepts only them, and scripts/seed.mjs and the end-to-end tests (e2e/) act as them.
// They are not real people and have no Google accounts, so they can never sign in to the live portal.
// Plain JS so the Node scripts can import it too.

/** @type {Record<string, { email: string, name: string, title: string, department: string, role: 'requester' | 'marketing' | 'lead' | 'admin', is_approver?: boolean, manager?: string }>} */
export const TEST_PEOPLE = {
  owner: {
    email: 'alex.owner@overyondr.com',
    name: 'Alex Owner',
    title: 'Portal admin',
    department: 'Marketing',
    role: 'admin',
    is_approver: true,
  },
  lead: {
    email: 'lee.lead@overyondr.com',
    name: 'Lee Lead',
    title: 'Head of Marketing',
    department: 'Marketing',
    role: 'lead',
    is_approver: true,
  },
  dana: {
    email: 'dana.designer@overyondr.com',
    name: 'Dana Designer',
    title: 'Senior Designer',
    department: 'Marketing',
    role: 'marketing',
  },
  casey: { email: 'casey.copy@overyondr.com', name: 'Casey Copy', title: 'Content Lead', department: 'Marketing', role: 'marketing' },
  morgan: {
    email: 'morgan.manager@overyondr.com',
    name: 'Morgan Manager',
    title: 'VP Sales',
    department: 'Sales',
    role: 'requester',
    is_approver: true,
  },
  riley: {
    email: 'riley.director@overyondr.com',
    name: 'Riley Director',
    title: 'Director of Partnerships',
    department: 'Partnerships',
    role: 'requester',
    is_approver: true,
  },
  sam: {
    email: 'sam.requester@overyondr.com',
    name: 'Sam Requester',
    title: 'Account Executive',
    department: 'Sales',
    role: 'requester',
    manager: 'morgan.manager@overyondr.com',
  },
  jo: {
    email: 'jo.sales@overyondr.com',
    name: 'Jo Sales',
    title: 'Sales Manager',
    department: 'Sales',
    role: 'requester',
    manager: 'morgan.manager@overyondr.com',
  },
  kai: {
    email: 'kai.partnerships@overyondr.com',
    name: 'Kai Partnerships',
    title: 'Partnerships Manager',
    department: 'Partnerships',
    role: 'requester',
    manager: 'riley.director@overyondr.com',
  },
};

/** Who handles each request type by default on staging. */
export const TEST_ROUTING = {
  presentation: 'dana.designer@overyondr.com',
  copywriting: 'casey.copy@overyondr.com',
  blog_article: 'casey.copy@overyondr.com',
};

export const TEST_EMAILS = Object.values(TEST_PEOPLE).map((p) => p.email);
