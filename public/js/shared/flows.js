// The marketing task framework (owner, 28 Dec 2026): for every request type, which marketing team owns it, the steps
// that make it, which team does each step, how long each step usually takes and how much work it is. One source for
// the shareable page (/process), the timeline shown on the brief, and the project created in Yondr Tasks.
//
// Teams: P Product Marketing, G Growth Marketing, B Brand Marketing (the three marketing specialties); Q the requester;
// X outside marketing (legal, customers, partners, vendors, the print portal); L a marketing lead (triage).
//
// A step: { id, team, title, detail?, days, hours?, when? }
//   days   working days the step usually takes, start to finish (the standard timeline adds these up)
//   hours  hands-on work for the marketing person doing it (what the workload counts); none for Q and X steps
//   when   the brief answers that switch the step on (see applies()); no `when` = always
//   team 'O' the request's owning team (see ownerFor; a flow with `ownerIf` has an owner that depends on the brief)
//
// Printing (owner, 30 Dec 2026): nothing is printed through the portal, and marketing designs to the print specs.
//   Every printed piece: marketing supplies the print-ready files and recommends a vendor (owner, 31 Dec 2026).
//   Most printing: the requester orders it outside the portal.
//   Trade show and large presentation pieces (booths, backdrops, banners, pull-ups, large signs): marketing is
//     accountable, not responsible: in the loop, with a say, and approves the printer's proof (printProof steps).
//   Merchandise: marketing is accountable and responsible: Brand orders it, approves the proofs and ships it.
//
// The days and hours are a first proposal for the team to correct (owner: "we'll likely fine tune").

export const TEAMS = {
  P: { name: 'Product Marketing', short: 'Product', marketing: true },
  G: { name: 'Growth Marketing', short: 'Growth', marketing: true },
  B: { name: 'Brand Marketing', short: 'Brand', marketing: true },
  Q: { name: 'Requester', short: 'Requester', marketing: false },
  X: { name: 'Outside marketing', short: 'Outside', marketing: false },
  L: { name: 'Marketing lead', short: 'Lead', marketing: true },
  O: { name: 'The owner’s team', short: 'Owner', marketing: true },
};
export const SPECIALTIES = ['P', 'G', 'B'];

/** Hours of focused work a marketer is counted for in a working day (the rest is meetings, email, reviews). */
export const DEFAULT_DAILY_HOURS = 6;

/** Large presentation pieces in Print, signage or packaging: marketing approves the printer's proof. */
export const LARGE_PIECES = ['Banners', 'Pull-up / retractable', 'Signs for entrances'];
/** The two steps where marketing is accountable but not responsible for printing (trade show and large pieces). */
const printProof = (when) => [
  {
    id: 'printing',
    team: 'Q',
    title: 'Send the files to the printer and share their proof',
    detail: 'With the recommended vendor (or another one marketing agrees to), outside the portal.',
    days: 2,
    ...(when ? { when } : {}),
  },
  {
    id: 'print_proof',
    team: 'B',
    title: 'Approve the printer’s proof',
    detail: 'Marketing is accountable: colour, size, materials and logo use are checked before anything is printed.',
    days: 1,
    hours: 1,
    ...(when ? { when } : {}),
  },
];

export const FLOWS = {
  copywriting: {
    owner: 'B',
    why: 'Brand keeps one Yondr voice across every page, email and script.',
    steps: [
      {
        id: 'confirm',
        team: 'B',
        title: 'Confirm the ask',
        detail: 'What it’s for, length, tone and call to action.',
        days: 0.5,
        hours: 0.5,
      },
      {
        id: 'message',
        team: 'P',
        title: 'Supply the message and facts',
        detail: 'Key points and claims to use.',
        days: 1,
        hours: 1.5,
        when: { f: 'copy_for', any: ['product'] },
      },
      { id: 'draft', team: 'B', title: 'Write the first draft', days: 1, hours: 3 },
      { id: 'review', team: 'Q', title: 'Review the draft', detail: 'One round of comments.', days: 1 },
      { id: 'final', team: 'B', title: 'Revise and deliver', detail: 'Final copy in Yondr’s voice.', days: 0.5, hours: 1.5 },
    ],
  },
  blog_article: {
    owner: 'G',
    why: 'Articles exist to be found and read: Growth Marketing leads search, distribution and results.',
    steps: [
      {
        id: 'angle',
        team: 'G',
        title: 'Set the angle and keywords',
        detail: 'Topic, search keywords, where it’s published.',
        days: 0.5,
        hours: 1,
      },
      { id: 'facts', team: 'P', title: 'Check the facts and sources', detail: 'Product accuracy and claims.', days: 1, hours: 1 },
      { id: 'draft', team: 'G', title: 'Write the draft', detail: 'Or edit the byline’s draft.', days: 2, hours: 5 },
      { id: 'byline', team: 'Q', title: 'Byline approves', days: 1, when: { f: 'byline', filled: true } },
      { id: 'edit', team: 'B', title: 'Edit for voice and add the image', days: 1, hours: 2 },
      { id: 'publish', team: 'G', title: 'Publish and promote', detail: 'Blog, newsletter, social.', days: 0.5, hours: 1.5 },
      {
        id: 'report',
        team: 'G',
        title: 'Report at 30 days',
        detail: 'Views, time on page, sign-ups (after delivery).',
        days: 0,
        hours: 0.5,
        after: true,
      },
    ],
  },
  case_study: {
    owner: 'P',
    why: 'Customer proof is Product Marketing’s core material for sales.',
    steps: [
      {
        id: 'permission',
        team: 'X',
        title: 'Customer agrees to share',
        detail: 'No interview until they say yes.',
        days: 3,
        when: { f: 'approved_to_share', not: 'yes' },
      },
      { id: 'interview', team: 'P', title: 'Interview the customer', detail: 'Results, quotes, before and after.', days: 2, hours: 2 },
      { id: 'write', team: 'P', title: 'Write the story', days: 2, hours: 5 },
      { id: 'customer', team: 'X', title: 'Customer approves quotes and results', days: 3 },
      {
        id: 'photos',
        team: 'B',
        title: 'Arrange photos',
        detail: 'A photography request is opened.',
        days: 0.5,
        hours: 0.5,
        when: { f: 'photos_available', not: 'Yes' },
      },
      { id: 'design', team: 'B', title: 'Design each format', detail: 'Web page, PDF, slide.', days: 2, hours: 5 },
      { id: 'publish', team: 'G', title: 'Publish and promote', detail: 'Website, email, social.', days: 1, hours: 2 },
      { id: 'library', team: 'P', title: 'Add to the sales kit and library', days: 0.5, hours: 0.5 },
    ],
  },
  press_release: {
    owner: 'B',
    why: 'Brand runs Yondr’s public voice and media relationships.',
    steps: [
      { id: 'confirm', team: 'B', title: 'Confirm the news and timing', detail: 'Embargo, partners, spokesperson.', days: 0.5, hours: 0.5 },
      { id: 'facts', team: 'P', title: 'Supply product facts', days: 1, hours: 1 },
      { id: 'write', team: 'B', title: 'Write the release', days: 1, hours: 3 },
      { id: 'quote', team: 'Q', title: 'Spokesperson approves the quote', days: 1 },
      {
        id: 'partner',
        team: 'X',
        title: 'Partner approves',
        detail: 'Their name, logo and quote.',
        days: 2,
        when: { f: 'partners', filled: true },
      },
      { id: 'legal', team: 'X', title: 'Legal reviews', days: 2, when: { f: 'legal_review', is: 'yes' } },
      { id: 'distribute', team: 'B', title: 'Distribute', detail: 'Wire and media list, under embargo.', days: 0.5, hours: 1.5 },
      { id: 'amplify', team: 'G', title: 'Amplify', detail: 'Website news, social and email.', days: 0.5, hours: 1.5 },
      { id: 'coverage', team: 'B', title: 'Track coverage', detail: 'After delivery.', days: 0, hours: 1, after: true },
    ],
  },
  internal_comms: {
    owner: 'B',
    why: 'Brand Marketing leads internal comms; no approval step (unchanged).',
    steps: [
      { id: 'confirm', team: 'B', title: 'Confirm channel, sender and date', days: 0.5, hours: 0.5 },
      { id: 'write', team: 'B', title: 'Write or edit', detail: 'Starting from the draft if there is one.', days: 0.5, hours: 1.5 },
      { id: 'sender', team: 'Q', title: 'Sender approves', days: 0.5 },
      { id: 'send', team: 'B', title: 'Send or post', days: 0.5, hours: 0.5 },
    ],
  },
  presentation: {
    owner: 'P',
    why: 'Decks tell the product story: Product Marketing shapes it, Brand designs it.',
    steps: [
      {
        id: 'confirm',
        team: 'P',
        title: 'Confirm purpose and audience',
        detail: 'Talk length, event, slide count.',
        days: 0.5,
        hours: 0.5,
      },
      { id: 'story', team: 'P', title: 'Write the storyline', detail: 'Outline and key messages.', days: 1, hours: 3 },
      { id: 'adapt', team: 'P', title: 'Start from the existing deck', days: 0.5, hours: 1, when: { f: 'adapt_existing', is: 'yes' } },
      { id: 'design', team: 'B', title: 'Design the slides', days: 2, hours: 6 },
      { id: 'review', team: 'Q', title: 'Review the draft', days: 1 },
      { id: 'final', team: 'B', title: 'Revise, polish and brand review', days: 1, hours: 2 },
    ],
  },
  collateral: {
    owner: 'P',
    why: 'A leave-behind explains the product: Product Marketing shapes what it says.',
    steps: [
      { id: 'confirm', team: 'P', title: 'Confirm piece and use', detail: 'Digital or print, size, sections.', days: 0.5, hours: 0.5 },
      { id: 'copy', team: 'P', title: 'Write the copy', days: 1, hours: 3, when: { f: 'content_ready', not: 'ready' } },
      { id: 'design', team: 'B', title: 'Design the layout', detail: 'Or adapt the existing piece.', days: 2, hours: 4 },
      { id: 'review', team: 'Q', title: 'Review the draft', days: 1 },
      { id: 'final', team: 'B', title: 'Brand review and final files', days: 0.5, hours: 1 },
      {
        id: 'library',
        team: 'P',
        title: 'Add to the sales library',
        detail: 'Asset Library, so it isn’t asked for twice.',
        days: 0.5,
        hours: 0.5,
      },
    ],
  },
  sales_kit: {
    owner: 'P',
    why: 'A kit is enablement end to end: messages, pieces and rep training.',
    steps: [
      { id: 'confirm', team: 'P', title: 'Confirm segment, users and launch', days: 0.5, hours: 1 },
      { id: 'messages', team: 'P', title: 'Set positioning and messages', detail: 'Shared by every piece.', days: 2, hours: 5 },
      { id: 'write', team: 'P', title: 'Write the pieces', detail: 'Battlecards, one-pagers, talk tracks.', days: 3, hours: 10 },
      {
        id: 'emails',
        team: 'G',
        title: 'Write and build the email sequences',
        detail: 'In the email or CRM tool.',
        days: 2,
        hours: 4,
        when: { f: 'kit_items', any: ['Email templates or sequences'] },
      },
      { id: 'design', team: 'B', title: 'Design every piece', days: 3, hours: 10 },
      { id: 'review', team: 'Q', title: 'Sales leader reviews', days: 2 },
      { id: 'final', team: 'B', title: 'Brand review and final files', days: 1, hours: 2 },
      { id: 'launch', team: 'P', title: 'Launch and train the reps', detail: 'Where the kit lives, how to use it.', days: 1, hours: 3 },
    ],
  },
  proposal: {
    owner: 'P',
    why: 'Proposals are deal-specific product answers; the deadline is fixed.',
    steps: [
      { id: 'docs', team: 'Q', title: 'Share the RFP documents and deal', detail: 'Deadline, value, CRM link.', days: 0.5 },
      { id: 'plan', team: 'P', title: 'Plan the response', detail: 'What’s needed, who writes what.', days: 0.5, hours: 1 },
      { id: 'write', team: 'P', title: 'Write the answers', days: 2, hours: 8 },
      {
        id: 'design',
        team: 'B',
        title: 'Format and design',
        detail: 'In the required submission format.',
        days: 1,
        hours: 3,
        when: { f: 'help_needed', any: ['Design and layout'] },
      },
      { id: 'terms', team: 'Q', title: 'The account’s salesperson confirms pricing and terms', days: 1 },
      { id: 'legal', team: 'X', title: 'Legal or finance reviews', days: 1, when: { f: 'help_needed', any: ['Pricing pages'] } },
      { id: 'check', team: 'P', title: 'Check against every requirement', days: 0.5, hours: 1 },
      { id: 'submit', team: 'Q', title: 'Submit', detail: 'The account’s salesperson submits it.', days: 0 },
    ],
  },
  graphic_design: {
    owner: 'B',
    why: 'One-off design work is Brand’s craft.',
    steps: [
      { id: 'confirm', team: 'B', title: 'Confirm what, where and sizes', days: 0.5, hours: 0.5 },
      {
        id: 'content',
        team: 'P',
        title: 'Check the content and data',
        days: 0.5,
        hours: 1,
        when: { f: 'graphic_kind', any: ['infographic', 'report', 'chart'] },
      },
      { id: 'draft', team: 'B', title: 'Design the first draft', days: 1.5, hours: 4 },
      { id: 'review', team: 'Q', title: 'Review the draft', days: 1 },
      { id: 'final', team: 'B', title: 'Revise, export and file', detail: 'Saved to the Asset Library.', days: 0.5, hours: 1.5 },
    ],
  },
  print_signage: {
    owner: 'B',
    why: 'Brand designs every piece to spec; you print it, and marketing approves the printer’s proof for banners, pull-ups and large signs.',
    steps: [
      {
        id: 'confirm',
        team: 'B',
        title: 'Confirm the pieces and their print specs',
        detail: 'Sizes, material and the printer’s template: what shapes the design.',
        days: 0.5,
        hours: 0.5,
      },
      { id: 'design', team: 'B', title: 'Design the pieces', days: 2, hours: 4 },
      { id: 'proof', team: 'Q', title: 'Approve the proof', days: 1 },
      {
        id: 'final',
        team: 'B',
        title: 'Print-ready files and a recommended vendor',
        detail: 'Sized, with bleed and marks as the printer asks; marketing recommends who should print it.',
        days: 0.5,
        hours: 1,
      },
      ...printProof({ f: 'items', any: LARGE_PIECES }),
    ],
  },
  brand_assets: {
    owner: 'B',
    why: 'Brand keeps the logos and templates; no approval step (unchanged).',
    steps: [
      {
        id: 'library',
        team: 'B',
        title: 'Check the Asset Library first',
        detail: 'Often it already exists: send the link.',
        days: 0.5,
        hours: 0.25,
      },
      { id: 'lockup', team: 'B', title: 'Create the co-branded lockup', days: 1, hours: 2, when: { f: 'partner_logo', filled: true } },
      { id: 'partner', team: 'X', title: 'Partner approves the lockup', days: 2, when: { f: 'partner_logo', filled: true } },
      { id: 'deliver', team: 'B', title: 'Export, deliver and file', detail: 'In the file types asked for.', days: 0.5, hours: 0.5 },
    ],
  },
  paid_ads: {
    owner: 'G',
    why: 'Paid media is spend against a goal: Growth Marketing manages budget, targeting and results.',
    steps: [
      { id: 'confirm', team: 'G', title: 'Confirm goal, budget, flight and targeting', days: 0.5, hours: 1 },
      { id: 'message', team: 'P', title: 'Supply message and offer', days: 1, hours: 1 },
      { id: 'copy', team: 'G', title: 'Write the ad copy', days: 1, hours: 2 },
      { id: 'creative', team: 'B', title: 'Design the creative', days: 2, hours: 5, when: { f: 'creative_ready', not: 'have' } },
      { id: 'media', team: 'B', title: 'Arrange new photo or video', days: 1, hours: 1, when: { f: 'new_media', is: 'yes' } },
      { id: 'review', team: 'Q', title: 'Review in the ad library', days: 1 },
      {
        id: 'build',
        team: 'G',
        title: 'Build campaigns and tracking',
        detail: 'Brand check included; landing page tested.',
        days: 1,
        hours: 3,
      },
      { id: 'launch', team: 'G', title: 'Launch', days: 0.5, hours: 0.5 },
      {
        id: 'report',
        team: 'G',
        title: 'Optimise weekly and report',
        detail: 'After launch, against the goal.',
        days: 0,
        hours: 1,
        after: true,
      },
    ],
  },
  email_campaign: {
    owner: 'G',
    why: 'Email is a channel: Growth Marketing manages lists, sending and results.',
    steps: [
      { id: 'confirm', team: 'G', title: 'Confirm kind, list and send date', days: 0.5, hours: 0.5 },
      { id: 'message', team: 'P', title: 'Supply the message', days: 1, hours: 1, when: { f: 'email_kind', any: ['single', 'sequence'] } },
      { id: 'copy', team: 'G', title: 'Write the emails', days: 1, hours: 3, when: { f: 'copy_ready', not: 'yes' } },
      { id: 'design', team: 'B', title: 'Design the template or header', days: 1, hours: 2 },
      { id: 'build', team: 'G', title: 'Build, set the list and tracking', days: 0.5, hours: 2 },
      { id: 'test', team: 'Q', title: 'Approve the test send', days: 1 },
      { id: 'send', team: 'G', title: 'Schedule and send', days: 0.5, hours: 0.5 },
      { id: 'report', team: 'G', title: 'Report results', detail: 'After sending.', days: 0, hours: 0.5, after: true },
    ],
  },
  web_page: {
    // Landing pages (owner, 30 Dec 2026: the website is Brand's; this request is for landing pages, which convert).
    owner: 'G',
    why: 'Landing pages exist to convert: Growth Marketing leads the build, forms and results; Product Marketing writes it and Brand Marketing designs it.',
    steps: [
      { id: 'confirm', team: 'G', title: 'Confirm goal, audience and live date', days: 0.5, hours: 0.5 },
      { id: 'copy', team: 'P', title: 'Write the page copy', days: 2, hours: 4 },
      { id: 'design', team: 'B', title: 'Design the page', detail: 'On the Yondr site’s design system.', days: 2, hours: 6 },
      { id: 'build', team: 'G', title: 'Build the page and SEO', days: 2, hours: 6 },
      {
        id: 'form',
        team: 'G',
        title: 'Build the form',
        detail: 'Fields and where leads go.',
        days: 1,
        hours: 2,
        when: { f: 'form_needed', is: true },
      },
      { id: 'review', team: 'Q', title: 'Review on staging', days: 1 },
      { id: 'publish', team: 'G', title: 'Brand check and publish with tracking', days: 0.5, hours: 1 },
      { id: 'report', team: 'G', title: 'Report at 30 days', detail: 'Visits and conversions.', days: 0, hours: 0.5, after: true },
    ],
  },
  social_media: {
    // Owner, 30 Dec 2026: a post is Product Marketing's, a campaign Growth Marketing's; Growth runs the channels either way.
    owner: 'P',
    ownerIf: [{ when: { f: 'social_kind', any: ['campaign'] }, owner: 'G', label: 'campaigns' }],
    ownerLabel: 'posts',
    why: 'Product Marketing leads posts (what we say); Growth Marketing leads campaigns and runs the channels; Brand Marketing designs.',
    steps: [
      { id: 'confirm', team: 'O', title: 'Confirm platforms, dates and the ask', days: 0.5, hours: 0.25 },
      {
        id: 'plan',
        team: 'G',
        title: 'Plan the campaign',
        detail: 'Goal, audience, calendar and how it’s measured.',
        days: 1,
        hours: 2,
        when: { f: 'social_kind', any: ['campaign'] },
      },
      {
        id: 'message',
        team: 'P',
        title: 'Set the message',
        detail: 'What the campaign says about Yondr.',
        days: 1,
        hours: 1,
        when: { f: 'social_kind', any: ['campaign'] },
      },
      { id: 'write', team: 'O', title: 'Write the posts', days: 0.5, hours: 1.5 },
      { id: 'design', team: 'B', title: 'Design graphics or clips', days: 1, hours: 2 },
      { id: 'media', team: 'B', title: 'Arrange new photo or video', days: 1, hours: 1, when: { f: 'new_media', is: 'yes' } },
      { id: 'review', team: 'Q', title: 'Review', days: 0.5 },
      { id: 'schedule', team: 'G', title: 'Schedule and tag', detail: 'On Yondr’s channels.', days: 0.5, hours: 0.5 },
      {
        id: 'report',
        team: 'G',
        title: 'Report on the campaign',
        detail: 'Reach, engagement and the goal.',
        days: 0,
        hours: 1,
        after: true,
        when: { f: 'social_kind', any: ['campaign'] },
      },
    ],
  },
  trade_show: {
    owner: 'B',
    why: 'Brand designs the booth and kit to the exhibitor’s specs; you or the vendor print it, and marketing approves the proof.',
    steps: [
      {
        id: 'confirm',
        team: 'B',
        title: 'Confirm the booth specs and deadlines',
        detail: 'Booth size, the exhibitor manual’s file specs and its artwork deadline.',
        days: 1,
        hours: 1,
      },
      { id: 'message', team: 'P', title: 'Set booth message and demo story', days: 1, hours: 2 },
      {
        id: 'design',
        team: 'B',
        title: 'Design booth graphics',
        detail: 'Backdrop, table throw, banner stands, signage.',
        days: 3,
        hours: 8,
      },
      {
        id: 'handouts',
        team: 'B',
        title: 'Design the handouts',
        days: 2,
        hours: 4,
        when: { f: 'kit_items', any: ['Handouts or one-pagers'] },
      },
      { id: 'review', team: 'Q', title: 'Review', days: 1 },
      {
        id: 'final',
        team: 'B',
        title: 'Final files and a recommended vendor',
        detail: 'Print-ready to the exhibitor’s specs, by the manual’s artwork deadline; marketing recommends who should print it.',
        days: 1,
        hours: 2,
      },
      ...printProof(),
    ],
  },
  event_support: {
    // Owner, 30 Dec 2026: events are Brand Marketing's, sponsorships Product Marketing's; Growth promotes and follows up.
    owner: 'B',
    ownerIf: [{ when: { f: 'event_kind', any: ['sponsor'] }, owner: 'P', label: 'sponsorships' }],
    ownerLabel: 'events',
    why: 'Brand Marketing leads events and Product Marketing leads sponsorships; Growth Marketing promotes and follows up; Product Marketing writes any talk.',
    steps: [
      { id: 'confirm', team: 'O', title: 'Confirm kind, goal, guests and budget', days: 0.5, hours: 1 },
      {
        id: 'sponsorship',
        team: 'P',
        title: 'Confirm the package and what we get',
        detail: 'Benefits, assets due, deadlines.',
        days: 1,
        hours: 2,
        when: { f: 'event_kind', any: ['sponsor'] },
      },
      {
        id: 'plan',
        team: 'B',
        title: 'Plan the event and invitations',
        detail: 'Venue, run of show, guest list.',
        days: 2,
        hours: 5,
        when: { f: 'event_kind', any: ['hosted', 'customer'] },
      },
      { id: 'talk', team: 'P', title: 'Write the talk track or session', days: 2, hours: 4, when: { f: 'event_kind', any: ['speaking'] } },
      {
        id: 'brand',
        team: 'B',
        title: 'Brand the event and materials',
        detail: 'Signage, slides, our logo and assets for sponsors.',
        days: 2,
        hours: 4,
      },
      { id: 'promote', team: 'G', title: 'Registration and promotion', days: 2, hours: 3 },
      { id: 'host', team: 'Q', title: 'Host or attend', days: 0 },
      { id: 'followup', team: 'G', title: 'Follow up and report', detail: 'After the event.', days: 0, hours: 2, after: true },
    ],
  },
  swag: {
    owner: 'B',
    why: 'Merchandise is printed by marketing: Brand chooses the products, approves the proofs, places the order and ships it.',
    steps: [
      { id: 'confirm', team: 'B', title: 'Confirm items, quantity, recipients and budget', days: 0.5, hours: 0.5 },
      { id: 'quotes', team: 'B', title: 'Choose products and get quotes', days: 2, hours: 2 },
      { id: 'proof', team: 'B', title: 'Apply the design and get proofs', days: 2, hours: 2 },
      { id: 'approve', team: 'Q', title: 'Approve the proof', days: 1 },
      {
        id: 'order',
        team: 'B',
        title: 'Place the order and manage production',
        detail: 'Marketing is accountable and responsible for merch printing.',
        days: 0.5,
        hours: 1,
      },
      { id: 'produce', team: 'X', title: 'Vendor produces', days: 7 },
      { id: 'ship', team: 'B', title: 'Ship to recipients', days: 2, hours: 1 },
    ],
  },
  webinar: {
    owner: 'G',
    why: 'A webinar is judged by registrations and follow-up: Growth runs it, Product Marketing fills it.',
    steps: [
      { id: 'confirm', team: 'G', title: 'Confirm title, date, platform and goal', days: 0.5, hours: 1 },
      { id: 'content', team: 'P', title: 'Shape content and brief speakers', detail: 'Outline and slides.', days: 2, hours: 4 },
      { id: 'design', team: 'B', title: 'Design slides and promo graphics', days: 2, hours: 5 },
      { id: 'promote', team: 'G', title: 'Build registration and promote', detail: 'Page, emails, social; reminders.', days: 2, hours: 4 },
      { id: 'dryrun', team: 'Q', title: 'Speakers do a dry run', days: 1 },
      { id: 'run', team: 'G', title: 'Run the webinar', days: 0.5, hours: 2 },
      { id: 'followup', team: 'G', title: 'Send the recording and report', detail: 'After the webinar.', days: 0, hours: 2, after: true },
    ],
  },
  video: {
    owner: 'B',
    why: 'Video is brand craft: Brand Marketing leads production and editing.',
    steps: [
      { id: 'confirm', team: 'B', title: 'Confirm kind, length, format and where shown', days: 0.5, hours: 1 },
      { id: 'script', team: 'P', title: 'Write the script or key messages', days: 2, hours: 3, when: { f: 'script', empty: true } },
      { id: 'releases', team: 'Q', title: 'Collect releases and site permission', days: 2, when: { f: 'shoot_needed', is: 'yes' } },
      {
        id: 'shoot',
        team: 'B',
        title: 'Plan and run the shoot',
        detail: 'With the crew.',
        days: 3,
        hours: 8,
        when: { f: 'shoot_needed', is: 'yes' },
      },
      { id: 'edit', team: 'B', title: 'Edit the first cut', days: 3, hours: 10 },
      { id: 'review', team: 'Q', title: 'Review the cut', days: 1 },
      { id: 'final', team: 'B', title: 'Revise, caption and export', detail: 'In each aspect ratio.', days: 1, hours: 4 },
      { id: 'publish', team: 'G', title: 'Publish and track', days: 0.5, hours: 1 },
    ],
  },
  photography: {
    owner: 'B',
    why: 'Brand Marketing looks after the photo library and its style.',
    steps: [
      { id: 'confirm', team: 'B', title: 'Confirm kind, date, place and shot list', days: 0.5, hours: 1 },
      {
        id: 'permission',
        team: 'Q',
        title: 'Get site permission and releases',
        detail: 'Checked before the shoot (unchanged).',
        days: 2,
        when: { f: 'site_permission', not: 'yes' },
      },
      { id: 'book', team: 'B', title: 'Book the photographer', days: 1, hours: 1 },
      { id: 'shoot', team: 'B', title: 'Run the shoot', days: 1, hours: 4 },
      { id: 'edit', team: 'B', title: 'Select, edit and file', detail: 'Delivered and added to the Asset Library.', days: 2, hours: 4 },
    ],
  },
  research: {
    owner: 'P',
    why: 'Research informs positioning and decisions: Product Marketing’s job.',
    steps: [
      { id: 'confirm', team: 'P', title: 'Confirm the question and the decision', days: 0.5, hours: 1 },
      {
        id: 'data',
        team: 'G',
        title: 'Pull data or send the survey',
        detail: 'Analytics, CRM, survey.',
        days: 2,
        hours: 3,
        when: { f: 'research_kind', any: ['Customer survey'] },
      },
      { id: 'research', team: 'P', title: 'Research and analyse', days: 3, hours: 10 },
      { id: 'write', team: 'P', title: 'Write the findings', days: 1, hours: 3 },
      { id: 'readout', team: 'Q', title: 'Readout with the requester', days: 1 },
    ],
  },
  media_pr: {
    owner: 'B',
    why: 'Brand Marketing leads media relationships and Yondr’s public story.',
    steps: [
      { id: 'confirm', team: 'B', title: 'Confirm outlet, deadline and angle', days: 0.5, hours: 0.5 },
      { id: 'facts', team: 'P', title: 'Supply facts and proof points', days: 0.5, hours: 1 },
      { id: 'draft', team: 'B', title: 'Draft the pitch, submission or prep notes', days: 1, hours: 3 },
      { id: 'review', team: 'Q', title: 'Spokesperson reviews', days: 0.5 },
      { id: 'submit', team: 'B', title: 'Submit or pitch', days: 0.5, hours: 0.5 },
      { id: 'prep', team: 'B', title: 'Prepare the spokesperson', days: 0.5, hours: 1.5, when: { f: 'pr_kind', any: ['interview'] } },
    ],
  },
  other: {
    owner: 'L',
    why: 'Nobody can own what isn’t known yet: a marketing lead triages it within one working day.',
    steps: [
      {
        id: 'triage',
        team: 'L',
        title: 'Triage and choose a flow',
        detail: 'The closest flow above, or a short custom one, with its owner.',
        days: 1,
        hours: 0.5,
      },
    ],
  },
};

// ------------------------------------------------------------------ rules

const asList = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

/** Whether a step's `when` holds for a brief's answers (no `when`, or no brief: the step applies). */
export function applies(step, answers) {
  const w = step.when;
  if (!w) return true;
  if (!answers) return true;
  const v = answers[w.f];
  if (w.filled) return asList(v).some((x) => String(x).trim() !== '' && x !== 'unknown') || (typeof v === 'number' && v > 0);
  if (w.empty) return asList(v).every((x) => String(x).trim() === '');
  if ('is' in w) return v === w.is || (w.is === true && (v === 'yes' || v === 'on' || v === 1));
  if ('not' in w) return v !== w.not;
  if (w.any) return asList(v).some((x) => w.any.includes(x));
  return true;
}

/** The steps a request of this type gets, given its brief (all steps when no brief is given). */
/**
 * The team that owns a request of this type with this brief: the flow's owner, or an `ownerIf` rule that matches (e.g.
 * a sponsorship is Product Marketing's). Without a brief: the flow's default owner.
 */
export function ownerFor(typeId, answers) {
  const flow = FLOWS[typeId] || FLOWS.other;
  if (answers) for (const r of flow.ownerIf || []) if (applies({ when: r.when }, answers)) return r.owner;
  return flow.owner;
}

/** The steps a request of this type gets, given its brief (all steps when no brief is given). Team 'O' = the owner's. */
export function stepsFor(typeId, answers) {
  const flow = FLOWS[typeId] || FLOWS.other;
  const owner = ownerFor(typeId, answers);
  return flow.steps.filter((s) => applies(s, answers)).map((s) => (s.team === 'O' ? { ...s, team: owner } : s));
}

/** Working days the steps take one after another, before delivery (`after` steps happen once it's delivered). */
export function standardDays(steps) {
  return Math.ceil(steps.filter((s) => !s.after).reduce((n, s) => n + s.days, 0));
}

/** The quickest timeline (only the steps that always apply) and the longest (every step), in working days. */
export function timelineRange(typeId) {
  const flow = FLOWS[typeId] || FLOWS.other;
  return { min: standardDays(flow.steps.filter((s) => !s.when)), max: standardDays(flow.steps) };
}

/** Marketing hours a request of this type needs, per specialty, given its steps. */
export function hoursByTeam(steps) {
  const out = {};
  for (const s of steps) if (s.hours && TEAMS[s.team].marketing) out[s.team] = (out[s.team] || 0) + s.hours;
  return out;
}

// ------------------------------------------------------------------ alerts (who hears what, in marketing)
// Calm by default (handbook 06 "Emails to people"): only the people a step concerns, at the moment it concerns them.
// Under the platform's email rule only asks are emailed: the owner's new work, a date the team can't make, and the
// requester's review. "Your turn" and "late" are in the bell of Yondr Tasks (and each person's roundup, if they chose one).

/** Days past a step's due date before its team's lead is told (the owner and the person on it are told at once). */
export const LEAD_ESCALATION_DAYS = 3;

/**
 * Who is alerted for a step: { turn, late, escalate } as plain words.
 *   turn      when the step starts (the previous one is done, or the project starts with it)
 *   late      the day after it is due and not done
 *   escalate  LEAD_ESCALATION_DAYS working days late
 */
export function alertsFor(step, owner) {
  const t = TEAMS[step.team];
  const ownerName = owner === 'L' ? 'the marketing lead' : `the owner (${TEAMS[owner]?.short || 'marketing'})`;
  if (step.team === 'Q') {
    return {
      turn: 'The requester (email and bell)',
      late: `The requester, and ${ownerName}`,
      escalate: null,
    };
  }
  if (step.team === 'X') return { turn: `${cap(ownerName)}, who follows it up`, late: cap(ownerName), escalate: null };
  return {
    turn: `The ${t.name} person on it`,
    late: `Them, and ${ownerName}`,
    escalate: `The ${t.name} lead`,
  };
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** The alerts that aren't tied to one step. */
export const REQUEST_ALERTS = [
  {
    when: 'The request is approved',
    who: 'The request’s owner; the person on the first step',
    how: 'Email and bell (owner); bell in Yondr Tasks',
  },
  {
    when: 'The team can’t make the requested date',
    who: 'The owner and their team lead; the requester sees the earliest realistic date on the brief and the request',
    how: 'Email and bell',
  },
  { when: 'A step is done', who: 'The person on the next step (“your turn”)', how: 'Bell in Yondr Tasks' },
  { when: 'A step is a day late', who: 'The person on it and the owner', how: 'Bell in Yondr Tasks' },
  { when: `A step is ${LEAD_ESCALATION_DAYS} working days late`, who: 'That team’s lead', how: 'Bell in Yondr Tasks' },
  { when: 'Every step is done', who: 'The owner: send it for review or mark it delivered', how: 'Bell' },
  { when: 'Work is ready for review', who: 'The requester', how: 'Email and bell' },
];
