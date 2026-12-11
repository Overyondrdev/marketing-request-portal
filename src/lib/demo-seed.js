// The demo data for staging and local development: fictional people's projects and requests in every state the
// walkthrough needs (scripts/seed.mjs runs it through the API from Node; on staging, Staging tools → "Reset the demo"
// runs it inside the Worker through the same API). Plain JS with no Node or Worker imports.
//
// seedDemo({ call, age, log }):
//   call(who, method, path, body?, file?) → the API's JSON, as that person (throws on an error status)
//   age(ref, { days, due_date })          → staging only: move a request's history back (quiet or overdue); optional
import { TEST_PEOPLE, TEST_ROUTING } from './test-people.js';

const P = Object.fromEntries(Object.entries(TEST_PEOPLE).map(([k, p]) => [k, p.email]));
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const png = {
  type: 'image/png',
  data: Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) =>
    c.charCodeAt(0),
  ),
};

async function people(call) {
  for (const e of Object.values(P)) await call(e, 'GET', '/api/me');
  // Locally, P.owner is an admin because .dev.vars has OWNER_EMAILS="alex.owner@overyondr.com"; on staging the reset
  // already made them one.
  for (const [k, p] of Object.entries(TEST_PEOPLE)) {
    if (k === 'owner') continue;
    await call(P.owner, 'PUT', `/api/admin/people/${encodeURIComponent(p.email)}`, {
      role: p.role,
      name: p.name,
      title: p.title,
      department: p.department,
      ...(p.is_approver ? { is_approver: true } : {}),
      ...(p.manager ? { manager_email: p.manager } : {}),
    });
  }
  for (const [type, who] of Object.entries(TEST_ROUTING)) await call(P.owner, 'PUT', `/api/admin/types/${type}`, { default_assignee: who });
}

const base = (objective, audience) => ({ objective, audience, region: ['United States'] });
// Projects group related requests (fictional). Requests point at them with `project`.
const PROJECTS = {
  bts: {
    by: 'sam',
    name: 'Back-to-school 2027',
    event: 45,
    description: 'Help families get ready for a phone-free school year, from open house to the first week.',
    audience: ['Parents & families', 'Schools (K-12)'],
    // A collaborative project: Sam invited Jo and Kai, who see its requests, add their own and comment.
    members: ['jo', 'kai'],
  },
  webinar: {
    by: 'sam',
    name: 'Spring webinar for district leaders',
    event: 30,
    description: 'Get district leaders to register for, and come to, the spring webinar.',
    audience: ['Schools (K-12)'],
  },
  ascd: {
    by: 'jo',
    name: 'ASCD Annual 2027',
    event: 45,
    description: 'Book demos with district leaders at the booth, and follow up after the show.',
    audience: ['Schools (K-12)'],
  },
};

const SAMPLES = [
  // A second request waiting on Morgan, so the Approver walkthrough can approve one and decline another.
  {
    by: 'sam',
    type: 'presentation',
    title: 'Webinar slides for district leaders',
    due: 21,
    to: 'pending_approval',
    project: 'webinar',
    refs: true,
    brief: {
      ...base('Give the webinar speaker a short deck that walks district leaders through a phone-free first semester.', ['Schools (K-12)']),
      purpose: 'conference',
      adapt_existing: 'no',
      has_count: 'yes',
      count: 12,
      talk_length: 30,
      file_format: 'Google Slides',
    },
  },
  // Sam's own work in every state a requester meets (the home page and video walk-through use these).
  {
    by: 'sam',
    type: 'social_media',
    title: 'LinkedIn posts for the spring webinar',
    project: 'webinar',
    due: 16,
    to: 'needs_info',
    ask: 'Should these go out from the Yondr page, or from your profile too? And do you have a speaker photo we can use?',
    brief: {
      ...base('Get district leaders to register for the spring webinar.', ['Schools (K-12)']),
      platforms: ['LinkedIn'],
      account: 'yondr',
      has_count: 'yes',
      count: 3,
      content_idea: 'A save-the-date, a speaker spotlight and a last-call reminder.',
    },
  },
  {
    by: 'sam',
    type: 'collateral',
    title: 'Parent FAQ handout for open house',
    refs: true,
    project: 'bts',
    due: 9,
    to: 'in_review',
    brief: {
      ...base('Answer the questions parents ask most at open house, so staff can point to one page.', ['Parents & families']),
      piece: 'faq',
      usage: ['Printed', 'Emailed as PDF'],
      print_qty: 250,
      print_size: 'US Letter',
      content_ready: 'partial',
      key_message: 'The phone-free day is simple, and here is who to ask.',
    },
  },
  {
    by: 'sam',
    type: 'video',
    title: 'Short explainer for the district website',
    project: 'bts',
    due: 25,
    to: 'draft',
    brief: { ...base('Show how the pouch works in under a minute.', ['Parents & families', 'Schools (K-12)']) },
  },
  {
    by: 'sam',
    type: 'presentation',
    title: 'District superintendent pitch deck',
    due: 18,
    to: 'completed',
    rating: 5,
    brief: {
      ...base(
        'Give the sales team a deck that walks superintendents through the first year of a phone-free school, with results from current districts.',
        ['Schools (K-12)'],
      ),
      purpose: 'sales',
      adapt_existing: 'yes',
      adapt_link: 'https://docs.google.com/presentation/d/example',
      file_format: 'Google Slides',
      has_count: 'yes',
      count: 20,
      outline: 'Problem, how the pouch works, rollout timeline, results, pricing, next steps.',
    },
  },
  {
    by: 'jo',
    type: 'trade_show',
    title: 'ASCD Annual booth kit',
    project: 'ascd',
    due: 40,
    to: 'in_progress',
    brief: {
      ...base('Book demos with district leaders at the booth and collect qualified leads.', ['Schools (K-12)']),
      event_name: 'ASCD Annual Conference',
      event_dates: { start: day(45), end: day(47) },
      location: 'Convention center',
      booth_size: '10x20',
      kit_items: [
        'Backdrop or booth graphics',
        'Table throw',
        'Handouts or one-pagers',
        'Demo pouches and unlocking base',
        'Lead capture (badge scanner or form)',
      ],
      handout_qty: 500,
      ship_to: {
        name: 'Advance warehouse',
        line1: '100 Example Way',
        city: 'Example City',
        region: 'TX',
        postal: '75001',
        country: 'United States',
      },
      ship_by: day(38),
      budget: 12000,
    },
  },
  {
    by: 'kai',
    type: 'paid_ads',
    title: 'Live music venue awareness campaign',
    due: 25,
    to: 'in_review',
    brief: {
      ...base('Reach venue owners and promoters ahead of festival season and drive demo requests.', ['Music & live events', 'Comedy']),
      channels: ['LinkedIn', 'Meta (Facebook & Instagram)'],
      ad_goal: 'leads',
      flight: { start: day(30), end: day(75) },
      budget: 15000,
      creative_ready: 'new',
      landing_url: 'https://www.overyondr.com/spaces/music',
    },
    links: [{ label: 'Ads in the ad library', url: 'https://ads.overyondrdev.com/' }],
  },
  {
    by: 'sam',
    type: 'case_study',
    title: 'Case study: first-year results at a pilot district',
    project: 'webinar',
    age: 8, // quiet: "No update for 6 days" and "Ask for an update"
    due: 30,
    to: 'pending_approval',
    brief: {
      ...base('Turn a pilot district’s first-year results into a story sales can share with similar districts.', [
        'Schools (K-12)',
        'Parents & families',
      ]),
      customer: 'Example Unified School District',
      customer_contact: 'Principal, by email',
      approved_to_share: 'verbal',
      formats: ['Web page', 'Designed PDF', 'Slide for decks'],
    },
  },
  {
    by: 'jo',
    type: 'collateral',
    title: 'Courts one-pager refresh',
    due: 12,
    to: 'needs_info',
    brief: {
      ...base('A one-pager court administrators can share internally to get budget approval.', ['Courts & government']),
      piece: 'one_pager',
      usage: ['Emailed as PDF', 'Printed'],
      print_qty: 'unknown', // "Unknown / not sure yet": the team helps estimate
      content_ready: 'partial',
    },
  },
  {
    by: 'kai',
    type: 'event_support',
    title: 'Partner summit dinner',
    assignTo: 'dana', // the Worker walkthrough: assigned to Dana, ready to start
    due: 35,
    to: 'approved',
    brief: {
      ...base('Thank our top partners and preview next year’s product updates.', ['Partners & distributors']),
      event_kind: 'hosted',
      event_name: 'Partner summit dinner',
      event_dates: { start: day(50), end: day(50) },
      location: 'New York',
      guests: 40,
      support_needed: ['Invitations', 'Signage', 'Presentation', 'Swag'],
    },
  },
  {
    by: 'sam',
    type: 'copywriting',
    title: 'Email copy for the back-to-school nurture',
    project: 'bts',
    age: 8, // quiet for a while: "No update for 6 days", ready for Sam to ask for an update
    due: 6,
    to: 'in_progress',
    priority: 'high',
    brief: {
      ...base('Re-engage districts that asked for pricing last spring.', ['Schools (K-12)']),
      copy_for: 'email',
      scope: 'new',
      length: 'A short paragraph',
      tone: ['Warm', 'Confident'],
      cta: 'Book a call',
    },
  },
  {
    by: 'jo',
    type: 'swag',
    title: 'Branded tees for the field team',
    project: 'ascd',
    due: 9,
    to: 'rejected',
    rush: 'Needed before the regional kickoff.',
    brief: {
      ...base('Make the field team recognizable at school visits.', ['Yondr team (internal)']),
      swag_items: ['T-shirts'],
      swag_qty: 60,
      quantities: '60 tees: 15 S, 25 M, 15 L, 5 XL',
      ship_to: { line1: '1 Example St', city: 'Example', country: 'United States' },
      budget: 1500,
    },
  },
  {
    by: 'kai',
    type: 'web_page',
    title: 'Fix the broken form on the universities page',
    due: 4,
    to: 'completed',
    rating: 4,
    brief: {
      ...base('Leads from the universities page are not reaching the CRM.', ['Universities']),
      web_kind: 'fix',
      page_url: 'https://www.overyondr.com/spaces/universities',
      changes: 'The contact form shows an error on submit.',
    },
  },
  {
    by: 'sam',
    type: 'blog_article',
    title: 'What teachers notice in the first month phone-free',
    due: 20,
    to: 'approved',
    brief: {
      ...base('Answer the question parents ask most: does it actually change the classroom?', ['Parents & families', 'Schools (K-12)']),
      publish_where: 'yondr_blog',
      topic: 'What teachers notice in the first month',
      word_count: 'Standard (700-1,200 words)',
    },
  },
  {
    by: 'jo',
    type: 'video',
    title: 'Testimonial video from a high school principal',
    overdue: true, // due two days ago, still in production; Kai asked for an update
    followup: 'Is this still on track? The principal is asking.',
    due: -3,
    to: 'in_progress',
    priority: 'urgent',
    brief: {
      ...base('A short testimonial for the website and social, from a principal at a current customer school.', ['Schools (K-12)']),
      video_kind: 'testimonial',
      length: '30-60 seconds',
      shoot_needed: 'no',
      footage_link: 'https://drive.google.com/example',
      where_shown: ['Website', 'Social'],
    },
  },
  {
    by: 'kai',
    type: 'press_release',
    title: 'Announce the new distribution partnership',
    due: 14,
    to: 'draft',
    brief: { ...base('Announce the partnership to trade press.', ['Press & media', 'Partners & distributors']) },
  },
  {
    by: 'sam',
    type: 'brand_assets',
    title: 'Co-branded logo for a district newsletter',
    due: 3,
    to: 'completed',
    rating: 5,
    brief: {
      ...base('The district wants to mention Yondr in its parent newsletter.', ['Parents & families']),
      assets_needed: ['Yondr logo files'],
      who_uses: 'District communications office, parent newsletter',
    },
  },
  {
    by: 'jo',
    type: 'research',
    title: 'State legislation tracker for Q1 planning',
    due: 15,
    to: 'on_hold',
    brief: {
      ...base('Prioritize states for outreach next quarter.', ['Policymakers', 'Yondr team (internal)']),
      question: 'Which states have phone-free school bills moving this session?',
      decision: 'Where we send policy outreach and sales resources.',
    },
  },
  // Jo, a collaborator on Sam's Back-to-school project, adds her own request to it.
  {
    by: 'jo',
    type: 'collateral',
    title: 'Open-house one-pager for principals',
    project: 'bts',
    due: 12,
    to: 'in_progress',
    assignTo: 'dana',
    watchers: ['sam'],
    brief: {
      ...base('Give principals one page they can hand to families at open house, explaining how the phone-free day works.', [
        'Schools (K-12)',
        'Parents & families',
      ]),
      piece: 'one_pager',
      usage: ['Printed'],
      print_qty: 200,
      print_size: 'US Letter',
      content_ready: 'partial',
    },
  },
  // More of Sam's drafts (My requests → Drafts; delete needs the double opt-in).
  {
    by: 'sam',
    type: 'copywriting',
    title: 'Email to principals about pouch pick-up',
    due: 20,
    to: 'draft',
    refs: true,
    brief: { ...base('Remind principals where and when to pick up the pouches before the first day.', ['Schools (K-12)']) },
  },
  {
    by: 'jo',
    type: 'social_media',
    title: 'Booth teaser posts for ASCD',
    project: 'ascd',
    due: 30,
    to: 'pending_approval',
    watchers: ['sam'],
    brief: {
      ...base('Get district leaders to visit the booth at ASCD Annual.', ['Schools (K-12)']),
      platforms: ['LinkedIn'],
      account: 'yondr',
      has_count: 'yes',
      count: 2,
      content_idea: 'A booth teaser the week before, and a reminder on day one.',
    },
  },
];

// Final review (the daily veto; README "Final review"): seeded after the rest, once Riley is named as the final
// reviewer, so every other sample is approved the usual way. One waits in final review, one was vetoed.
const FINAL_REVIEW_SAMPLES = [
  {
    by: 'jo',
    type: 'collateral',
    title: 'District pricing one-pager',
    due: 18,
    to: 'final_review',
    brief: {
      ...base('Give district buyers one page with the pricing tiers and what each includes.', ['Schools (K-12)']),
      piece: 'one_pager',
      usage: ['Emailed as PDF'],
      content_ready: 'partial',
      key_message: 'Simple pricing, with everything a district needs to start.',
    },
  },
  {
    by: 'sam',
    type: 'social_media',
    title: 'Instagram reel for the spring open house',
    due: 12,
    to: 'vetoed',
    veto: 'We already have an open house reel from the fall in the Asset Library. Reuse it with the new date instead.',
    brief: {
      ...base('Get more families to the spring open house.', ['Parents & families']),
      platforms: ['Instagram'],
      account: 'yondr',
      has_count: 'yes',
      count: 1,
      content_idea: 'A 20-second reel: the pouch, a calm classroom, the open house date.',
      new_media: 'no', // media releases (PR #26): no new photos or video of people
    },
  },
];

async function advance(call, s, projectRefs) {
  const who = P[s.by];
  const { request } = await call(who, 'POST', '/api/requests', {
    type_id: s.type,
    ...(s.project ? { project: projectRefs[s.project] } : {}),
  });
  const ref = request.ref;
  await call(who, 'PATCH', `/api/requests/${ref}`, {
    title: s.title,
    brief: s.brief,
    due_date: day(Math.max(s.due, 2)),
    priority: s.priority || 'normal',
  });
  if (s.refs)
    await call(
      who,
      'PUT',
      `/api/requests/${ref}/files?kind=reference&name=reference.png&purpose=reference&note=${encodeURIComponent('The look we liked last year; for tone only.')}`,
      null,
      png,
    );
  if (s.to === 'draft') return ref;
  await call(who, 'POST', `/api/requests/${ref}/actions/submit`, {});
  const approver = (await call(who, 'GET', `/api/requests/${ref}`)).request.approver_email || P.lead;
  if (s.to === 'pending_approval') return ref;
  if (s.to === 'rejected') {
    await call(approver, 'POST', `/api/requests/${ref}/actions/reject`, {
      note: 'Let’s use the existing stock first. Check with ops on sizes.',
    });
    return ref;
  }
  await call(approver, 'POST', `/api/requests/${ref}/actions/approve`, { note: 'Approved.' }).catch(() => {});
  if (s.to === 'final_review') return ref;
  if (s.to === 'vetoed') {
    await call(P.riley, 'POST', `/api/requests/${ref}/actions/veto`, { note: s.veto });
    return ref;
  }
  if (s.assignTo) await call(P.lead, 'POST', `/api/requests/${ref}/actions/assign`, { assignee: P[s.assignTo] });
  if (s.to === 'approved') return ref;
  let d = await call(P.lead, 'GET', `/api/requests/${ref}`);
  const maker = d.request.assignee_email || P.dana;
  if (!d.request.assignee_email) await call(P.lead, 'POST', `/api/requests/${ref}/actions/assign`, { assignee: maker });
  await call(maker, 'POST', `/api/requests/${ref}/actions/start`, { estimated_date: day(Math.max(s.due - 1, 1)) });
  await call(maker, 'POST', `/api/requests/${ref}/comments`, { body: 'Got it — I’ll share a first draft early next week.' });
  if (s.to === 'needs_info') {
    await call(maker, 'POST', `/api/requests/${ref}/comments`, {
      kind: 'question',
      body: s.ask || 'Which court systems is this for, and do you have the latest pricing sheet?',
      blocking: true,
    });
    return ref;
  }
  if (s.to === 'on_hold') {
    await call(P.lead, 'POST', `/api/requests/${ref}/actions/hold`, { note: 'Waiting on the policy team’s list.' });
    return ref;
  }
  if (s.to === 'in_progress') return ref;
  if (s.links) await call(maker, 'PATCH', `/api/requests/${ref}`, { links: s.links });
  else await call(maker, 'PUT', `/api/requests/${ref}/files?kind=deliverable&name=draft-v1.png`, null, png);
  await call(maker, 'POST', `/api/requests/${ref}/actions/deliver`, { note: 'First draft is attached. Let me know what you think.' });
  if (s.to === 'in_review') return ref;
  await call(who, 'POST', `/api/requests/${ref}/actions/accept`, { rating: s.rating || 5, rating_comment: 'Thank you!' });
  return ref;
}

/**
 * @param {{ call: (who: string, method: string, path: string, body?: any, file?: any) => Promise<any>,
 *   age?: ((ref: string, b: { days: number, due_date?: string }) => Promise<unknown>) | null, log?: (m: string) => void,
 *   parallel?: boolean }} o
 */
export async function seedDemo({ call, age = null, log = () => {}, parallel = false }) {
  await people(call);
  const projectRefs = {};
  for (const [key, p] of Object.entries(PROJECTS)) {
    const d = await call(P[p.by], 'POST', '/api/projects', {
      name: p.name,
      description: p.description,
      audience: p.audience,
      event_date: day(p.event),
    });
    projectRefs[key] = d.project.ref;
    for (const m of p.members || []) await call(P[p.by], 'POST', `/api/projects/${d.project.ref}/members`, { email: P[m] });
    log(`project           ${p.name} (${d.project.ref})${p.members ? ` · with ${p.members.join(', ')}` : ''}`);
  }
  const refs = {};
  const one = async (s) => {
    const ref = await advance(call, s, projectRefs);
    refs[s.title] = ref;
    // Make some requests look older (quiet for a while, or overdue), then follow up on one.
    if (age && ref && (s.age || s.overdue)) await age(ref, { days: s.age || 3, ...(s.overdue ? { due_date: day(-2) } : {}) });
    if (ref && s.followup) await call(P[s.by], 'POST', `/api/requests/${ref}/actions/follow_up`, { note: s.followup });
    // Following: the requester adds colleagues who want updates.
    for (const w of s.watchers || []) await call(P[s.by], 'POST', `/api/requests/${ref}/watchers`, { email: P[w] });
    log(`${s.to.padEnd(17)} ${s.title}${ref ? ` (${ref})` : ''}${s.project ? ` · ${PROJECTS[s.project].name}` : ''}`);
  };
  // In order by default (stable refs for the CLI); `parallel` runs the requests side by side (the Worker's reset).
  if (parallel) await Promise.all(SAMPLES.map(one));
  else for (const s of SAMPLES) await one(s);
  // Final review on, with Riley as the final reviewer, then its two samples.
  await call(P.owner, 'PUT', '/api/admin/process', { final_reviewers: [P.riley] });
  for (const s of FINAL_REVIEW_SAMPLES) await one(s);
  return { projects: projectRefs, requests: refs, count: SAMPLES.length + FINAL_REVIEW_SAMPLES.length };
}
