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
  // The Operations contact for media release forms (People & routing → Media release forms) in the demo.
  olive: {
    email: 'olive.ops@overyondr.com',
    name: 'Olive Operations',
    title: 'Operations Manager',
    department: 'Operations',
    role: 'requester',
  },
  // The vertical approvers in the demo (People & routing → Process → Approver by vertical).
  cora: {
    email: 'cora.commercial@overyondr.com',
    name: 'Cora Commercial',
    title: 'VP, Commercial',
    department: 'Sales',
    role: 'requester',
    is_approver: true,
  },
  ezra: {
    email: 'ezra.entertainment@overyondr.com',
    name: 'Ezra Entertainment',
    title: 'SVP, Entertainment',
    department: 'Sales',
    role: 'requester',
    is_approver: true,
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

/**
 * Staging's stand-in for the company people directory (the Team Contact List, via yondr-auth): what the directory
 * would say about each fictional person, including the optional Vertical and Region columns. Kai has no vertical in
 * it, so staging shows the one-time "Confirm your details" prompt.
 * @type {Record<string, { title?: string, team?: string, manager?: string, vertical?: string, region?: string }>}
 */
export const TEST_DIRECTORY = {
  'sam.requester@overyondr.com': {
    title: 'Account Executive',
    team: 'Sales',
    manager: 'morgan.manager@overyondr.com',
    vertical: 'Education',
    region: 'West',
  },
  'jo.sales@overyondr.com': {
    title: 'Sales Manager',
    team: 'Sales',
    manager: 'morgan.manager@overyondr.com',
    vertical: 'Commercial',
    region: 'Northeast',
  },
  'kai.partnerships@overyondr.com': { title: 'Partnerships Manager', team: 'Partnerships', manager: 'riley.director@overyondr.com' },
  'morgan.manager@overyondr.com': { title: 'VP Sales', team: 'Sales' },
  'riley.director@overyondr.com': { title: 'Director of Partnerships', team: 'Partnerships' },
  'dana.designer@overyondr.com': { title: 'Senior Designer', team: 'Marketing', manager: 'lee.lead@overyondr.com' },
  'casey.copy@overyondr.com': { title: 'Content Lead', team: 'Marketing', manager: 'lee.lead@overyondr.com' },
  'lee.lead@overyondr.com': { title: 'Head of Marketing', team: 'Marketing' },
  'olive.ops@overyondr.com': { title: 'Operations Manager', team: 'Operations' },
  'cora.commercial@overyondr.com': { title: 'VP, Commercial', team: 'Sales', vertical: 'Commercial' },
  'ezra.entertainment@overyondr.com': { title: 'SVP, Entertainment', team: 'Sales', vertical: 'Entertainment' },
};
