// The request catalog: every kind of work marketing takes on, and the questions that make a complete brief for it.
// Shared by the browser (renders the form) and the Worker (validates and scores briefs), so it must stay plain,
// dependency-free JavaScript. Admins can switch types off and change approval and default assignee from
// the portal (type_settings); everything else is edited here. README "Adding or changing a request type".
//
// Field types: text, textarea, select, cards (big single-choice tiles), multi (chips), date, daterange, number,
// quantity (how many to print or order: a whole number, or QTY_UNKNOWN when they don't know yet), money, url, links
// (several URLs), toggle, address.
// showIf: { field, equals | in | truthy } shows a question only when it applies.
// An option whose value is 'other' or 'Other' ("Something else") gets its own required text question right after it,
// `<id>_other`, shown only when that option is chosen (withOther; `otherLabel` words it).
// retiredOptions: answers no longer offered but still valid in older briefs. movedTo: a retired question whose answer
// now belongs to another one (migrateBrief moves it when a draft opens).
// weight: how much an optional answer adds to the brief score (required answers weigh 3).
// step: which step of the brief asks it (FLOW_STEPS ids). Type questions default to 'details'.
// examples: { good, avoid } shown under a question as a good and a weak answer (clearly generic, no facts or figures).
// Types may carry `departments` and `verticals` tags (typesFor() filters by them; untagged = for everyone), and
// `titleExample`. There is no fixed turnaround per type: whoever picks the work up estimates its delivery date
// (workflow.js); Home shows how long a type usually takes only from real delivered requests.

/** @typedef {{ value: string, label: string, hint?: string }} Option */
/** @typedef {{ good?: string, avoid?: string }} Examples */
/** @typedef {{ field: string, equals?: any, in?: any[], truthy?: boolean }} Cond */
/**
 * @typedef {{ id: string, label: string, type: string, required?: boolean, help?: string, placeholder?: string,
 *   options?: (string|Option)[], showIf?: Cond, min?: number, max?: number, maxLength?: number, weight?: number,
 *   width?: 'half'|'full', example?: string, step?: string, examples?: Examples, assist?: boolean, retired?: boolean,
 *   audienceByVertical?: boolean, otherLabel?: string, otherOf?: string,
 *   retiredOptions?: string[], movedTo?: string, regionDefault?: boolean }} Field
 */
/**
 * @typedef {{ id: string, category: string, name: string, summary: string, icon: string, keywords: string[],
 *   requiresApproval: boolean, deliverables: string, fields: Field[], adLibrary?: boolean, titleExample?: string,
 *   departments?: string[], verticals?: string[], needsMediaRelease?: boolean }} RequestType
 */

// How many to print or order (owner, Dec 2026: "unknown should be an option, and people just put a number in"): a
// whole number, or QTY_UNKNOWN. Older briefs may hold a number as text ("1,500") or words ("500–1000"): migrateBrief
// tidies drafts, formatAnswer shows either.
import { isWorkingDay } from './holidays.js';

export const QTY_UNKNOWN = 'unknown';
export const QTY_MAX = 1000000;
export const QTY_HELP = 'Not sure yet? Choose Unknown: the marketing team can help you estimate.';
const QUANTITY = { type: 'quantity', min: 1, max: QTY_MAX, help: QTY_HELP };

export const CATEGORIES = [
  { id: 'content', name: 'Copy & content', blurb: 'Words: copy, articles, case studies, press, internal comms', icon: 'pen' },
  { id: 'sales', name: 'Sales enablement', blurb: 'Decks, one-pagers, proposals and leave-behinds', icon: 'briefcase' },
  { id: 'design', name: 'Design & brand', blurb: 'Graphics, print, signage and brand files', icon: 'palette' },
  { id: 'digital', name: 'Digital & ads', blurb: 'Paid ads, email, landing pages and social', icon: 'megaphone' },
  { id: 'events', name: 'Events & field', blurb: 'Trade shows, events, swag and webinars', icon: 'tent' },
  { id: 'video', name: 'Video & photo', blurb: 'Video, animation and photography', icon: 'camera' },
  { id: 'insights', name: 'Research & PR', blurb: 'Market research, media and awards', icon: 'compass' },
  { id: 'other', name: 'Something else', blurb: 'Not sure where it fits? Start here', icon: 'sparkle' },
];

// Who Yondr talks to (from overyondr.com's spaces), used by every request.
export const AUDIENCES = [
  'Schools (K-12)',
  'Universities',
  'Parents & families',
  'Music & live events',
  'Comedy',
  'Courts & government',
  'Workplaces',
  'Hospitality',
  'Events & weddings',
  'Camps & youth programs',
  'Productions (film & TV)',
  'Partners & distributors',
  'Press & media',
  'Policymakers',
  'Investors',
  'Yondr team (internal)',
  'Other',
];
export const REGIONS = ['United States', 'United Kingdom & Ireland', 'Europe', 'Rest of world', 'Global'];
// Why a file is attached to a brief (each upload says which, plus a short note), so the designer knows what to do with it.
export const FILE_PURPOSES = [
  { value: 'reference', label: 'Reference or inspiration', hint: 'Something to look at, not to use' },
  { value: 'use', label: 'Use in the design', hint: 'e.g. a partner logo, a photo, data' },
  { value: 'requirement', label: 'Brand or partner requirement', hint: 'Guidelines or rules the work must follow' },
  { value: 'other', label: 'Other', hint: 'Please explain in the note' },
];

// Yondr's verticals (owner, Dec 2026). A requester works in one of these, or in an operational department.
export const VERTICALS = ['Education', 'Entertainment', 'Commercial', 'Special Events'];
// Departments where people cover a region (the profile asks for it only there).
export const REGION_DEPARTMENTS = ['Sales', 'Account Relations'];
export const DEPARTMENTS = [
  'Sales',
  'Account Relations',
  'Partnerships',
  'Customer Success',
  'Operations',
  'Product',
  'Policy & Government Affairs',
  'People',
  'Finance',
  'Executive',
  'Marketing',
  'Other',
];
export const PRIORITIES = [
  { value: 'low', label: 'Low', hint: 'Nice to have, flexible timing' },
  { value: 'normal', label: 'Normal', hint: 'No particular rush' },
  { value: 'high', label: 'High', hint: 'Tied to revenue or a fixed date' },
  { value: 'urgent', label: 'Urgent', hint: 'Blocking a deal, launch or event' },
];

// The steps of the brief, in order. Each base question names its step; a type's own questions are 'details'.
// `minutes` is only a fallback: the page estimates time left from the questions actually shown (estimateSeconds).
export const FLOW_STEPS = [
  { id: 'goal', label: 'Goal', title: 'What is it for?', lede: 'The goal and the audience matter more than the format.' },
  {
    id: 'details',
    label: 'Details',
    title: 'The specifics',
    lede: 'Questions for this kind of work. Skip what you don’t know; marketing will ask.',
  },
  {
    id: 'message',
    label: 'Message',
    title: 'What should it say?',
    lede: 'The one thing people must take away, and the words, data or content it must include.',
  },
  // Examples come before Timing (owner, Dec 2026): show what you mean while it's fresh, then say when.
  {
    id: 'references',
    label: 'Examples',
    title: 'Show what you mean',
    lede: 'Examples you like, drafts, logos, data or links. Anything that helps.',
  },
  { id: 'timing', label: 'Timing', title: 'When, and who approves it', lede: 'The date you need it, why, and who signs it off.' },
  { id: 'summary', label: 'Summary', title: 'Check your brief', lede: 'This is what your manager and the marketing team will read.' },
];

// Questions every request answers. Type questions follow in the 'details' step.
/** @type {Field[]} */
export const BASE_FIELDS = withOther([
  {
    // One box for the request in the person's own words (owner, Dec 2026): what it is, what they need, why, and who
    // it's for. "Suggest answers" reads it. The id stays `objective` so briefs written before keep their answer.
    id: 'objective',
    step: 'goal',
    label: 'In your own words: what is this, what do you need, why, and who is it for?',
    type: 'textarea',
    required: true,
    help: 'Write it as you’d explain it to a colleague. A few sentences is plenty: we’ll suggest answers to the other questions from it.',
    placeholder:
      'e.g. Parents keep asking how the phone-free day works. I need a printed flyer for back-to-school night that explains the pouch routine and who to contact, so families feel confident supporting it at home.',
    examples: {
      good: 'A flyer for parents at back-to-school night that explains the phone-free day and who to contact, so they support it at home.',
      avoid: 'Make a flyer.',
    },
    maxLength: 4000,
  },
  {
    id: 'audience',
    step: 'goal',
    label: 'Who is it for?',
    type: 'multi',
    required: true,
    options: AUDIENCES,
    otherLabel: 'Which other audience?',
    audienceByVertical: true,
    help: 'Pick every audience that will see it. The ones for your vertical come first.',
  },
  {
    id: 'audience_detail',
    step: 'goal',
    label: 'Anything specific about the audience?',
    type: 'text',
    weight: 1,
    placeholder: 'e.g. Principals in districts that already use pouches',
    maxLength: 300,
  },
  {
    id: 'key_message',
    step: 'message',
    label: 'The one thing they must take away',
    type: 'text',
    weight: 2,
    help: 'One plain sentence. If they remember nothing else, they remember this.',
    placeholder: 'e.g. Starting is simple, and we help at every step.',
    maxLength: 300,
  },
  {
    // One place for what the work must contain (owner, Dec 2026): it absorbed graphic design's "Text, data or content
    // to include" (that answer moves here when an old draft opens: migrateBrief). The id stays for stored briefs.
    id: 'must_include',
    step: 'message',
    label: 'Text, data or content to include, and anything to avoid',
    type: 'textarea',
    weight: 2,
    help: 'The words, numbers, logos, legal lines or product names it needs, and anything it must not say.',
    placeholder: 'e.g. Partner logo next to ours. The contact line for the front office. No prices.',
    maxLength: 4000,
  },
  {
    // Pre-selected from the requester's region when it is known (REGION_DEFAULTS); nothing is selected otherwise.
    id: 'region',
    step: 'message',
    label: 'Which regions will it be used in?',
    type: 'multi',
    options: [...REGIONS, { value: 'Other', label: 'Somewhere else' }],
    otherLabel: 'Where else?',
    weight: 1,
    regionDefault: true,
  },
  {
    id: 'due_reason',
    step: 'timing',
    label: 'Why that date?',
    type: 'text',
    weight: 1,
    help: 'An event, a launch, a meeting? It helps marketing plan, and tells your manager what’s at stake.',
    placeholder: 'e.g. Back-to-school night is on that evening',
    maxLength: 300,
  },
  {
    // The one place examples are asked for (graphic design's "Examples you like" moved here: migrateBrief).
    id: 'reference_links',
    step: 'references',
    label: 'Links to examples you like, drafts or shared folders',
    type: 'links',
    weight: 2,
    help: 'Google Drive, Dropbox or any page that shows what you mean.',
  },
  {
    // Filled by "Describe it in your own words" (never asked as a question): kept so the designer sees how the
    // requester put it.
    id: 'own_words',
    step: 'goal',
    label: 'In your own words',
    type: 'textarea',
    weight: 0,
    assist: true,
    maxLength: 4000,
  },
]);

/** The step a question is asked in. */
export const stepOf = (f) => f.step || 'details';

// The request types shown as cards on Home (the rest are one click away under "All request types").
export const FEATURED = ['presentation', 'collateral', 'graphic_design', 'social_media', 'email_campaign', 'event_support', 'video'];

// Audiences by the requester's vertical (their profile): these come first in the audience picker, the rest are one
// click away ("All audiences"). Configuration, not facts: change it here.
export const AUDIENCES_BY_VERTICAL = {
  Education: ['Schools (K-12)', 'Universities', 'Parents & families', 'Camps & youth programs'],
  Entertainment: ['Music & live events', 'Comedy', 'Productions (film & TV)'],
  Commercial: ['Workplaces', 'Hospitality', 'Courts & government'],
  'Special Events': ['Events & weddings', 'Music & live events', 'Comedy'],
};
/** The audience picker's options for a vertical: its own audiences first, then the rest (unknown vertical = all). */
export function audiencesFor(vertical) {
  const own = AUDIENCES_BY_VERTICAL[vertical] || [];
  return { own, rest: AUDIENCES.filter((a) => !own.includes(a)) };
}

/**
 * "Is there an existing asset we can adapt?" (optional; the designer decides when there isn't one).
 * @param {string} noun  the asset in this type's words, e.g. "deck"
 * @returns {Field[]}
 */
const adaptFields = (noun) => [
  {
    id: 'adapt_existing',
    label: `Is there an existing ${noun} we can adapt?`,
    type: 'cards',
    weight: 1,
    width: 'half',
    options: [
      { value: 'yes', label: 'Yes, start from one', hint: 'Link it below, or upload it' },
      { value: 'no', label: 'No, or not sure', hint: 'The designer will choose' },
    ],
  },
  {
    id: 'adapt_link',
    label: `Link to the ${noun} to adapt`,
    type: 'url',
    weight: 1,
    showIf: { field: 'adapt_existing', equals: 'yes' },
    help: 'Paste a link to it, or upload it on the Examples step as “Use in the design”.',
  },
];
/**
 * "Is there a specific number of slides?" Yes → how many. The words come from the type (slides, pages, posts…).
 * @param {string} units  plural, e.g. "slides"
 * @returns {Field[]}
 */
const countFields = (units) => [
  {
    id: 'has_count',
    label: `Is there a specific number of ${units}?`,
    type: 'cards',
    weight: 0,
    width: 'full',
    options: [
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No, the designer decides' },
    ],
  },
  {
    id: 'count',
    label: `How many ${units}?`,
    type: 'number',
    min: 1,
    max: 500,
    weight: 1,
    width: 'half',
    showIf: { field: 'has_count', equals: 'yes' },
  },
];

// "Will we film or photograph people for this?" on types that sometimes make new photos or video. Yes means signed
// media releases before work starts (MEDIA_RELEASE_RULES). Field id `new_media` (stable: stored in briefs).
const newMedia = (showIf) => ({
  id: 'new_media',
  label: 'Will we film or photograph people for this?',
  type: 'cards',
  required: true,
  options: [
    { value: 'yes', label: 'Yes, new photos or video' },
    { value: 'no', label: 'No' },
  ],
  help: 'If yes, we ask for the signed media releases before work starts.',
  ...(showIf ? { showIf } : {}),
});
const yesNo = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];
const toneOptions = ['Confident', 'Warm', 'Urgent', 'Authoritative', 'Playful', 'Inspiring', 'Straightforward'];
const formats = (...o) => o;

/** @type {RequestType[]} */
export const TYPES = [
  // ------------------------------------------------------------------ Copy & content
  {
    id: 'copywriting',
    category: 'content',
    name: 'Copywriting',
    icon: 'pen',
    requiresApproval: true,
    summary: 'Copy for a page, email, flyer, script or anything else that needs words.',
    keywords: ['copy', 'words', 'text', 'write', 'edit', 'proofread', 'messaging', 'tagline', 'headline'],
    deliverables: 'A Google Doc with the copy, ready for design or publishing.',
    fields: [
      {
        id: 'copy_for',
        label: 'What is the copy for?',
        type: 'cards',
        required: true,
        options: [
          { value: 'web', label: 'Web page', hint: 'Site or landing page' },
          { value: 'email', label: 'Email' },
          { value: 'print', label: 'Print piece', hint: 'Flyer, brochure, poster' },
          { value: 'script', label: 'Script', hint: 'Video, voice-over, talk' },
          { value: 'product', label: 'Product or packaging' },
          { value: 'other', label: 'Something else' },
        ],
      },
      {
        id: 'scope',
        label: 'New copy or editing existing copy?',
        type: 'cards',
        required: true,
        options: [
          { value: 'new', label: 'Write it new' },
          { value: 'edit', label: 'Edit or refresh what we have' },
          { value: 'proof', label: 'Proofread only' },
        ],
      },
      {
        id: 'existing_link',
        label: 'Link to the existing copy',
        type: 'url',
        required: true,
        showIf: { field: 'scope', in: ['edit', 'proof'] },
      },
      {
        id: 'length',
        label: 'Roughly how long?',
        type: 'select',
        weight: 2,
        options: ['A line or two', 'A short paragraph', 'Up to one page', 'A few pages', 'Not sure'],
      },
      { id: 'tone', label: 'Tone', type: 'multi', options: toneOptions, weight: 1 },
      { id: 'cta', label: 'What should readers do next?', type: 'text', weight: 2, placeholder: 'e.g. Book a demo, Download the guide' },
    ],
  },
  {
    id: 'blog_article',
    category: 'content',
    name: 'Blog post or article',
    icon: 'doc',
    requiresApproval: true,
    summary: 'A post for the Yondr blog, a guest article or a thought-leadership piece.',
    keywords: ['blog', 'article', 'post', 'thought leadership', 'op-ed', 'byline', 'guest post', 'seo'],
    deliverables: 'A drafted article with title, meta description and suggested images.',
    fields: [
      {
        id: 'publish_where',
        label: 'Where will it be published?',
        type: 'cards',
        required: true,
        options: [
          { value: 'yondr_blog', label: 'Yondr blog' },
          { value: 'guest', label: 'Another publication' },
          { value: 'linkedin', label: 'LinkedIn article' },
        ],
      },
      { id: 'publication', label: 'Which publication?', type: 'text', required: true, showIf: { field: 'publish_where', equals: 'guest' } },
      { id: 'topic', label: 'Topic or working title', type: 'text', required: true, maxLength: 200 },
      { id: 'byline', label: 'Whose name goes on it?', type: 'text', weight: 2, placeholder: 'e.g. Name and job title' },
      {
        id: 'sources',
        label: 'Sources, data or people to interview',
        type: 'textarea',
        weight: 2,
        help: 'Every fact and quote needs a source we can cite.',
      },
      {
        id: 'word_count',
        label: 'Length',
        type: 'select',
        weight: 1,
        options: ['Short (400-700 words)', 'Standard (700-1,200 words)', 'Long-form (1,200+ words)'],
      },
      {
        id: 'seo_keywords',
        label: 'Search terms to target',
        type: 'text',
        weight: 1,
        placeholder: 'e.g. phone-free schools, cell phone ban research',
      },
    ],
  },
  {
    id: 'case_study',
    category: 'content',
    name: 'Case study or customer story',
    icon: 'star',
    requiresApproval: true,
    summary: 'A customer success story with results, quotes and photos.',
    keywords: ['case study', 'customer story', 'testimonial', 'success story', 'results', 'reference'],
    deliverables: 'A written case study (doc and designed PDF), plus pull quotes for social and sales.',
    fields: [
      { id: 'customer', label: 'Customer or partner', type: 'text', required: true, placeholder: 'e.g. Example Unified School District' },
      {
        id: 'customer_contact',
        label: 'Customer contact we can interview',
        type: 'text',
        required: true,
        placeholder: 'Name, role, email',
      },
      {
        id: 'approved_to_share',
        label: 'Has the customer agreed to be featured?',
        type: 'cards',
        required: true,
        options: [
          { value: 'yes', label: 'Yes, in writing' },
          { value: 'verbal', label: 'Verbally' },
          { value: 'no', label: 'Not yet' },
        ],
        help: 'We need written approval before anything is published.',
      },
      {
        id: 'results',
        label: 'Results or numbers to highlight',
        type: 'textarea',
        weight: 3,
        help: 'Where do they come from? Survey, district data, news coverage…',
      },
      {
        id: 'formats',
        label: 'Formats needed',
        type: 'multi',
        required: true,
        options: formats('Web page', 'Designed PDF', 'Slide for decks', 'Social posts', 'Video'),
      },
      {
        id: 'photos_available',
        label: 'Do we have photos or video from them?',
        type: 'select',
        weight: 1,
        options: ['Yes', 'No, we need a shoot', 'Not sure'],
      },
    ],
  },
  {
    id: 'press_release',
    category: 'content',
    name: 'Press release or announcement',
    icon: 'news',
    requiresApproval: true,
    summary: 'News for the media: partnerships, launches, milestones, research.',
    keywords: ['press', 'press release', 'pr', 'announcement', 'news', 'media', 'launch', 'newswire'],
    deliverables: 'A press release, media list recommendation and social copy.',
    fields: [
      { id: 'news', label: 'What is the news?', type: 'textarea', required: true, help: 'One or two sentences a reporter would repeat.' },
      { id: 'embargo', label: 'Announcement date and time', type: 'date', required: true },
      { id: 'partners', label: 'Partners involved (and do they need to approve it?)', type: 'textarea', weight: 2 },
      { id: 'spokesperson', label: 'Yondr spokesperson for quotes', type: 'text', required: true },
      {
        id: 'distribution',
        label: 'Distribution',
        type: 'multi',
        weight: 2,
        options: ['Newswire', 'Targeted pitching', 'Yondr website', 'Social', 'Email to customers'],
      },
      { id: 'legal_review', label: 'Needs legal review?', type: 'cards', weight: 1, options: yesNo },
    ],
  },
  {
    id: 'internal_comms',
    category: 'content',
    name: 'Internal communication',
    icon: 'chat',
    requiresApproval: false,
    summary: 'An all-hands slide, company announcement, internal newsletter item or update.',
    keywords: ['internal', 'all hands', 'announcement', 'company update', 'newsletter', 'slack', 'memo', 'employee'],
    deliverables: 'The message in the format you need, ready to send.',
    fields: [
      {
        id: 'channel',
        label: 'How will it go out?',
        type: 'multi',
        required: true,
        options: ['Email', 'Slack', 'All-hands slide', 'Intranet', 'Printed notice'],
      },
      { id: 'sender', label: 'Who is it from?', type: 'text', required: true },
      { id: 'send_date', label: 'Send date', type: 'date', weight: 2 },
      { id: 'draft', label: 'Your draft or notes', type: 'textarea', weight: 3 },
    ],
  },

  // ------------------------------------------------------------------ Sales enablement
  {
    id: 'presentation',
    category: 'sales',
    name: 'Presentation or deck',
    icon: 'slides',
    requiresApproval: true,
    summary: 'A new deck, or design and story help on an existing one: sales, conference, board, training.',
    keywords: ['deck', 'presentation', 'slides', 'powerpoint', 'ppt', 'keynote', 'google slides', 'pitch', 'webinar slides', 'board deck'],
    deliverables: 'A branded deck in the format you choose.',
    fields: [
      {
        id: 'purpose',
        label: 'What kind of presentation?',
        type: 'cards',
        required: true,
        options: [
          { value: 'sales', label: 'Sales pitch', hint: 'For prospects or customers' },
          { value: 'conference', label: 'Conference talk' },
          { value: 'board', label: 'Board or investors' },
          { value: 'training', label: 'Training or onboarding' },
          { value: 'partner', label: 'Partner or policymaker' },
          { value: 'internal', label: 'Internal meeting' },
        ],
      },
      ...adaptFields('deck'),
      ...countFields('slides'),
      { id: 'talk_length', label: 'Talk length (minutes)', type: 'number', min: 1, max: 480, weight: 1, width: 'half' },
      {
        id: 'event_name',
        label: 'Event or meeting',
        type: 'text',
        weight: 1,
        width: 'half',
        showIf: { field: 'purpose', in: ['conference', 'board', 'partner'] },
      },
      { id: 'file_format', label: 'Format', type: 'select', required: true, options: ['Google Slides', 'PowerPoint', 'Keynote', 'PDF'] },
      // Retired (owner, Dec 2026): kept so earlier briefs still show their answers; never asked again.
      {
        id: 'starting_point',
        label: 'Starting point',
        type: 'cards',
        retired: true,
        options: [
          { value: 'new', label: 'Build it new' },
          { value: 'refresh', label: 'Redesign an existing deck' },
          { value: 'polish', label: 'Polish a few slides' },
        ],
      },
      { id: 'existing_deck', label: 'Link to the current deck', type: 'url', retired: true },
      {
        id: 'slide_count',
        label: 'About how many slides?',
        type: 'select',
        retired: true,
        options: ['1-5', '6-15', '16-30', '30+', 'Not sure'],
      },
      { id: 'presenter', label: 'Presenter', type: 'text', retired: true },
      { id: 'presentation_date', label: 'Presentation date', type: 'date', retired: true },
      { id: 'speaker_notes', label: 'Need speaker notes written?', type: 'toggle', retired: true },
      {
        id: 'outline',
        step: 'message',
        label: 'Outline, story or must-have slides',
        type: 'textarea',
        weight: 3,
        help: 'A rough list is perfect. Note any data or proof points you want in.',
      },
    ],
  },
  {
    id: 'collateral',
    category: 'sales',
    name: 'One-pager, brochure or sell sheet',
    icon: 'page',
    requiresApproval: true,
    summary: 'A leave-behind or downloadable: one-pager, brochure, flyer, FAQ or product sheet.',
    keywords: [
      'one pager',
      'one-pager',
      'brochure',
      'flyer',
      'sell sheet',
      'leave behind',
      'fact sheet',
      'product sheet',
      'faq',
      'pdf',
      'handout',
    ],
    deliverables: 'A designed PDF (and print files with a recommended vendor if it will be printed).',
    fields: [
      {
        id: 'piece',
        label: 'What piece?',
        type: 'cards',
        required: true,
        options: [
          { value: 'one_pager', label: 'One-pager' },
          { value: 'brochure', label: 'Brochure' },
          { value: 'flyer', label: 'Flyer' },
          { value: 'faq', label: 'FAQ' },
          { value: 'product_sheet', label: 'Product sheet' },
          { value: 'other', label: 'Other' },
        ],
      },
      {
        id: 'usage',
        label: 'How will it be used?',
        type: 'multi',
        required: true,
        options: ['Emailed as PDF', 'Printed', 'Website download', 'Shown on screen'],
      },
      {
        id: 'print_qty',
        retired: true, // owner, 28 Dec 2026: printing happens outside the portal; only print specs that shape the design are asked
        label: 'How many printed copies?',
        ...QUANTITY,
        required: true,
        showIf: { field: 'usage', in: ['Printed'] },
      },
      {
        id: 'print_size',
        label: 'Print size',
        type: 'select',
        weight: 1,
        options: ['US Letter', 'A4', 'Tri-fold', 'Postcard', 'Other'],
        showIf: { field: 'usage', in: ['Printed'] },
      },
      {
        id: 'content_ready',
        label: 'Is the content written?',
        type: 'cards',
        required: true,
        options: [
          { value: 'ready', label: 'Yes, it is attached' },
          { value: 'partial', label: 'Partly, needs work' },
          { value: 'none', label: 'No, please write it' },
        ],
      },
      ...adaptFields('piece'),
      ...countFields('pages'),
      { id: 'sections', step: 'message', label: 'What should it cover?', type: 'textarea', weight: 3 },
    ],
  },
  {
    id: 'sales_kit',
    category: 'sales',
    name: 'Sales kit',
    icon: 'briefcase',
    requiresApproval: true,
    summary: 'A set of sales materials for a segment, launch, campaign or new reps: deck, one-pagers, emails, battlecards and more.',
    keywords: [
      'sales kit',
      'kit',
      'enablement',
      'playbook',
      'toolkit',
      'battlecard',
      'talk track',
      'pitch kit',
      'launch kit',
      'onboarding',
    ],
    deliverables: 'Every piece listed, branded and organized in one shared folder, with a short guide on when to use each.',
    fields: [
      {
        id: 'kit_purpose',
        label: 'What is the kit for?',
        type: 'cards',
        required: true,
        options: [
          { value: 'segment', label: 'Selling into a segment', hint: 'e.g. districts, courts, venues' },
          { value: 'launch', label: 'A product or offer launch' },
          { value: 'campaign', label: 'A campaign or event push' },
          { value: 'onboarding', label: 'New sales reps' },
          { value: 'partner', label: 'Partners or distributors' },
          { value: 'refresh', label: 'Refreshing an existing kit' },
        ],
      },
      {
        id: 'existing_kit',
        label: 'Link to the current kit or folder',
        type: 'url',
        required: true,
        showIf: { field: 'kit_purpose', equals: 'refresh' },
      },
      {
        id: 'kit_items',
        label: 'What should be in it?',
        type: 'multi',
        required: true,
        options: [
          'Pitch deck',
          'One-pager or sell sheet',
          'Case studies or customer stories',
          'Email templates or sequences',
          'Call script or talk track',
          'Objection handling guide',
          'Competitive battlecard',
          'Pricing or proposal template',
          'FAQ',
          'Demo or product video',
          'Social posts for reps',
          'Printed leave-behinds',
          'Product images',
        ],
      },
      {
        id: 'print_qty',
        retired: true, // owner, 28 Dec 2026: printing happens outside the portal; only print specs that shape the design are asked
        label: 'How many printed leave-behinds?',
        ...QUANTITY,
        weight: 1,
        showIf: { field: 'kit_items', in: ['Printed leave-behinds'] },
      },
      {
        id: 'kit_users',
        label: 'Who will use the kit?',
        type: 'text',
        required: true,
        placeholder: 'e.g. The K-12 sales team, 12 reps across the US',
      },
      { id: 'kit_launch', label: 'When will reps start using it?', type: 'date', weight: 2 },
      {
        id: 'kit_home',
        label: 'Where should it live?',
        type: 'select',
        weight: 1,
        options: ['Shared Google Drive folder', 'HubSpot', 'Both', 'Not sure, recommend'],
      },
      {
        id: 'kit_messages',
        label: 'Pain points, proof points and objections to cover',
        type: 'textarea',
        weight: 3,
        help: 'What do buyers worry about, what convinces them, and what do reps hear most? Every claim needs a source.',
      },
      { id: 'kit_existing', label: 'Existing materials to reuse', type: 'links', weight: 2 },
    ],
  },
  {
    id: 'proposal',
    category: 'sales',
    name: 'Proposal or RFP support',
    icon: 'clipboard',
    requiresApproval: true,
    summary: 'Help with an RFP response, proposal, grant application or pricing document.',
    keywords: ['rfp', 'proposal', 'bid', 'tender', 'grant', 'quote', 'response', 'procurement', 'rfq'],
    deliverables: 'A branded, edited proposal document ready to submit.',
    fields: [
      { id: 'organization', label: 'Organization it is for', type: 'text', required: true },
      { id: 'submission_deadline', label: 'Submission deadline', type: 'date', required: true },
      { id: 'deal_value', label: 'Estimated deal value', type: 'money', weight: 2 },
      { id: 'crm_link', label: 'Link to the deal in the CRM', type: 'url', weight: 2 },
      {
        id: 'help_needed',
        label: 'What help do you need?',
        type: 'multi',
        required: true,
        options: ['Writing', 'Editing', 'Design and layout', 'Case studies or references', 'Data and research', 'Pricing pages'],
      },
      { id: 'rfp_docs', label: 'RFP or requirements (link)', type: 'url', weight: 2, help: 'Or attach the documents in the next step.' },
      {
        id: 'submission_format',
        label: 'How is it submitted?',
        type: 'select',
        weight: 1,
        options: ['Online portal', 'Email', 'Printed and mailed', 'In person', 'Not sure'],
      },
    ],
  },

  // ------------------------------------------------------------------ Design & brand
  {
    id: 'graphic_design',
    category: 'design',
    name: 'Graphic design',
    icon: 'palette',
    requiresApproval: true,
    summary: 'Infographics, illustrations, report layouts, certificates and other one-off graphics.',
    keywords: ['graphic', 'design', 'infographic', 'illustration', 'icon', 'layout', 'image', 'visual', 'certificate', 'chart', 'diagram'],
    deliverables: 'Final files in the sizes and formats you list.',
    fields: [
      {
        id: 'graphic_kind',
        label: 'What do you need designed?',
        type: 'cards',
        required: true,
        options: [
          { value: 'infographic', label: 'Infographic' },
          { value: 'illustration', label: 'Illustration or icon' },
          { value: 'report', label: 'Report or guide layout' },
          { value: 'chart', label: 'Chart or diagram' },
          { value: 'other', label: 'Something else' },
        ],
      },
      {
        id: 'where_used',
        label: 'Where will it be used?',
        type: 'multi',
        required: true,
        options: ['Website', 'Social', 'Email', 'Print', 'Presentation', 'Video', { value: 'Other', label: 'Something else' }],
        otherLabel: 'Where else will it be used?',
      },
      { id: 'sizes', label: 'Sizes or dimensions', type: 'text', weight: 2, placeholder: 'e.g. 1080×1080, US Letter, 16:9' },
      {
        id: 'file_types',
        label: 'File types',
        type: 'multi',
        weight: 1,
        // Delivery formats only: Yondr doesn't hand out source files (owner, Dec 2026). Older briefs may still hold
        // the retired option; it stays valid there and is dropped when a draft opens (migrateBrief).
        options: ['PNG', 'JPG', 'PDF', 'SVG', 'Print-ready PDF'],
        retiredOptions: ['Editable source (Figma, Canva…)'],
      },
      // Retired (owner, Dec 2026): asked once now, by must_include (Message) and reference_links (Examples).
      {
        id: 'content',
        step: 'message',
        label: 'Text, data or content to include',
        type: 'textarea',
        retired: true,
        movedTo: 'must_include',
      },
      { id: 'inspiration', step: 'references', label: 'Examples you like', type: 'links', retired: true, movedTo: 'reference_links' },
    ],
  },
  {
    id: 'print_signage',
    category: 'design',
    name: 'Print, signage or packaging',
    icon: 'sign',
    requiresApproval: true,
    summary: 'Posters, banners, school and venue signage, stickers, packaging and printed pieces.',
    keywords: ['print', 'signage', 'sign', 'poster', 'banner', 'sticker', 'decal', 'packaging', 'pouch', 'label', 'school sign', 'venue'],
    deliverables:
      'Print-ready files to spec and a recommended vendor; you print them (marketing approves the printer’s proof for banners, pull-ups and large signs).',
    fields: [
      {
        id: 'items',
        label: 'Items',
        type: 'multi',
        required: true,
        options: [
          'Posters',
          'Banners',
          'Pull-up / retractable',
          'Stickers or decals',
          'Signs for entrances',
          'Packaging or labels',
          'Postcards',
          'Other',
        ],
      },
      // How many is a plain number or Unknown (owner, Dec 2026); the breakdown by size stays as words. `quantities`
      // was required before this: older briefs keep their answer.
      { id: 'print_qty', retired: true, label: 'How many in total?', ...QUANTITY, required: true },
      {
        id: 'quantities',
        // Owner, 28 Dec 2026: only print specs that shape the design (sizes, material, the printer's template), not how many.
        label: 'Sizes and print specs for each piece',
        type: 'textarea',
        weight: 2,
        placeholder: 'e.g. posters 18×24", banners 3×6\' on vinyl, the printer’s template if there is one',
      },
      {
        id: 'printer',
        label: 'A printer or vendor you’d like to use, if any',
        help: 'Marketing recommends a vendor either way; tell us if you already have one in mind.',
        type: 'text',
        weight: 1,
        showIf: { field: 'items', in: ['Banners', 'Pull-up / retractable', 'Signs for entrances'] },
      },
      {
        id: 'production',
        retired: true, // owner, 28 Dec 2026: printing happens outside the portal; only print specs that shape the design are asked
        label: 'Who handles printing?',
        type: 'cards',
        required: true,
        options: [
          { value: 'marketing', label: 'Marketing orders it' },
          { value: 'me', label: 'I just need the files' },
        ],
      },
      {
        id: 'ship_to',
        retired: true,
        label: 'Ship to',
        type: 'address',
        required: true,
        showIf: { field: 'production', equals: 'marketing' },
      },
      {
        id: 'in_hand',
        retired: true,
        label: 'Needed in hand by',
        type: 'date',
        required: true,
        showIf: { field: 'production', equals: 'marketing' },
      },
      {
        id: 'budget',
        retired: true,
        label: 'Printing budget',
        type: 'money',
        weight: 2,
        showIf: { field: 'production', equals: 'marketing' },
      },
      {
        id: 'cost_center',
        retired: true, // owner, 28 Dec 2026: printing happens outside the portal; only print specs that shape the design are asked
        label: 'Cost center or budget owner',
        type: 'text',
        weight: 2,
        showIf: { field: 'production', equals: 'marketing' },
      },
    ],
  },
  {
    id: 'brand_assets',
    category: 'design',
    name: 'Brand files or templates',
    icon: 'shapes',
    requiresApproval: false,
    summary: 'Logos, co-branded lockups, brand guidelines, templates, email signatures, photos from our library.',
    keywords: [
      'logo',
      'brand',
      'brand guidelines',
      'template',
      'font',
      'colors',
      'co-brand',
      'lockup',
      'signature',
      'headshot',
      'photo library',
      'assets',
    ],
    deliverables: 'The files, sent through the portal.',
    fields: [
      {
        id: 'assets_needed',
        label: 'What do you need?',
        type: 'multi',
        required: true,
        options: [
          'Yondr logo files',
          'Co-branded logo (with a partner)',
          'Brand guidelines',
          'Slide or document template',
          'Email signature',
          'Photos from our library',
          'Product images',
          'Other',
        ],
      },
      {
        id: 'partner_logo',
        label: 'Partner name (attach their logo next)',
        type: 'text',
        required: true,
        showIf: { field: 'assets_needed', in: ['Co-branded logo (with a partner)'] },
      },
      {
        id: 'who_uses',
        label: 'Who will use them, and where?',
        type: 'text',
        required: true,
        help: 'If an outside party will use our logo, tell us who.',
      },
      { id: 'file_types', label: 'File types', type: 'multi', weight: 1, options: ['PNG', 'SVG', 'PDF', 'EPS', 'Any'] },
    ],
  },

  // ------------------------------------------------------------------ Digital & ads
  {
    id: 'paid_ads',
    category: 'digital',
    name: 'Paid ads',
    icon: 'megaphone',
    requiresApproval: true,
    adLibrary: true,
    summary: 'Search, social, display, video or audio ads. Creative is reviewed in the ad library.',
    keywords: [
      'ads',
      'ad',
      'advertising',
      'paid',
      'linkedin ads',
      'meta',
      'facebook',
      'instagram',
      'google ads',
      'display',
      'banner ads',
      'ppc',
      'campaign',
      'retargeting',
      'programmatic',
      'spotify',
    ],
    deliverables: 'Ad creative in every size and channel listed, reviewed and approved in the ad library, then launched.',
    fields: [
      {
        id: 'channels',
        label: 'Channels',
        type: 'multi',
        required: true,
        options: [
          'LinkedIn',
          'Meta (Facebook & Instagram)',
          'Google Search',
          'Google Display',
          'YouTube',
          'Programmatic display',
          'Audio (Spotify, podcasts)',
          'Print or out-of-home',
          'Not sure, recommend',
        ],
      },
      {
        id: 'ad_goal',
        label: 'Campaign goal',
        type: 'cards',
        required: true,
        options: [
          { value: 'awareness', label: 'Awareness' },
          { value: 'leads', label: 'Leads or demos' },
          { value: 'event', label: 'Event sign-ups' },
          { value: 'retarget', label: 'Retarget visitors' },
          { value: 'hiring', label: 'Hiring' },
        ],
      },
      { id: 'flight', label: 'Flight dates', type: 'daterange', required: true },
      { id: 'budget', label: 'Media budget', type: 'money', required: true },
      { id: 'cost_center', label: 'Cost center or budget owner', type: 'text', weight: 2 },
      {
        id: 'targeting',
        label: 'Targeting',
        type: 'textarea',
        weight: 3,
        placeholder: 'Job titles, regions, industries, lists, lookalikes…',
      },
      { id: 'landing_url', label: 'Where should the ads send people?', type: 'url', weight: 3 },
      {
        id: 'creative_ready',
        label: 'Creative',
        type: 'cards',
        required: true,
        options: [
          { value: 'new', label: 'Create new ads' },
          { value: 'resize', label: 'Adapt existing ads' },
          { value: 'have', label: 'I have creative, just run it' },
        ],
      },
      newMedia({ field: 'creative_ready', equals: 'new' }),
      {
        id: 'tracking',
        label: 'Tracking needed',
        type: 'multi',
        weight: 1,
        options: ['UTM links', 'HubSpot campaign', 'Conversion pixel', 'Call tracking'],
      },
    ],
  },
  {
    id: 'email_campaign',
    category: 'digital',
    name: 'Email campaign or newsletter',
    icon: 'mail',
    requiresApproval: true,
    summary: 'A marketing email, nurture sequence, customer newsletter or event invitation.',
    keywords: ['email', 'newsletter', 'nurture', 'sequence', 'drip', 'invite', 'invitation', 'hubspot', 'eblast', 'mailing'],
    deliverables: 'Built and tested email(s) in HubSpot, scheduled after your sign-off.',
    fields: [
      {
        id: 'email_kind',
        label: 'Type of email',
        type: 'cards',
        required: true,
        options: [
          { value: 'single', label: 'One-off send' },
          { value: 'sequence', label: 'Sequence or nurture' },
          { value: 'newsletter', label: 'Newsletter' },
          { value: 'invite', label: 'Event invitation' },
        ],
      },
      {
        id: 'email_count',
        label: 'How many emails in the sequence?',
        type: 'number',
        min: 2,
        max: 20,
        required: true,
        showIf: { field: 'email_kind', equals: 'sequence' },
      },
      {
        id: 'list',
        label: 'Who gets it? (list or segment)',
        type: 'text',
        required: true,
        placeholder: 'e.g. Active K-12 customers in CA, or HubSpot list name',
      },
      { id: 'send_date', label: 'Send date', type: 'date', required: true },
      { id: 'sender_name', label: 'From name', type: 'text', weight: 2, placeholder: 'e.g. The Yondr Team, or a person' },
      { id: 'cta', label: 'Call to action and link', type: 'text', weight: 3 },
      {
        id: 'copy_ready',
        label: 'Is the copy written?',
        type: 'cards',
        weight: 1,
        options: [
          { value: 'yes', label: 'Yes, attached' },
          { value: 'no', label: 'No, please write it' },
        ],
      },
    ],
  },
  {
    id: 'web_page',
    category: 'digital',
    // Owner, 30 Dec 2026: this request is for landing pages (the website itself is Brand's and isn't requested here).
    // The id stays `web_page` (stored in briefs); older briefs' answers about other kinds of page still show.
    name: 'Landing page',
    icon: 'browser',
    requiresApproval: true,
    summary: 'A landing page for a campaign, event or offer on overyondr.com, with a form if you need one.',
    keywords: [
      'landing page',
      'landing',
      'campaign page',
      'web',
      'webpage',
      'page',
      'form',
      'lead',
      'signup',
      'sign up',
      'register',
      'url',
    ],
    deliverables: 'The landing page live on overyondr.com (or a preview link for review first).',
    fields: [
      {
        id: 'web_kind',
        retired: true, // owner, 30 Dec 2026: every request of this type is a landing page
        label: 'What do you need?',
        type: 'cards',
        required: true,
        options: [
          { value: 'landing', label: 'New landing page', hint: 'For a campaign or event' },
          { value: 'page', label: 'New site page' },
          { value: 'update', label: 'Change an existing page' },
          { value: 'fix', label: 'Fix something broken' },
        ],
      },
      {
        id: 'page_url',
        retired: true,
        label: 'Page URL',
        type: 'url',
        required: true,
        showIf: { field: 'web_kind', in: ['update', 'fix'] },
      },
      {
        id: 'changes',
        retired: true,
        label: 'What should change?',
        type: 'textarea',
        required: true,
        showIf: { field: 'web_kind', in: ['update', 'fix'] },
      },
      {
        id: 'page_goal',
        label: 'Main action visitors should take',
        type: 'select',
        weight: 2,
        options: ['Book a demo / contact sales', 'Fill in a form', 'Download something', 'Register for an event', 'Learn more'],
      },
      {
        id: 'page_slug',
        label: 'Preferred address, if you have one',
        type: 'text',
        weight: 0,
        placeholder: 'e.g. overyondr.com/back-to-school',
      },
      { id: 'form_needed', label: 'Needs a form?', type: 'toggle', weight: 0 },
      {
        id: 'form_fields',
        label: 'Form fields and where leads should go',
        type: 'textarea',
        weight: 2,
        showIf: { field: 'form_needed', truthy: true },
      },
      { id: 'live_date', label: 'Go-live date', type: 'date', weight: 2 },
    ],
  },
  {
    id: 'social_media',
    category: 'digital',
    name: 'Social media post or campaign',
    icon: 'share',
    requiresApproval: true,
    summary: 'Organic posts for Yondr channels, or content for you to share.',
    keywords: ['social', 'linkedin', 'instagram', 'twitter', 'x', 'facebook', 'tiktok', 'post', 'organic', 'social media'],
    deliverables: 'Post copy and graphics or video, scheduled or sent to you to post.',
    fields: [
      // Owner, 30 Dec 2026: a post is Product Marketing's, a campaign Growth Marketing's (flows.js ownerIf).
      {
        id: 'social_kind',
        label: 'A post, or a campaign?',
        type: 'cards',
        required: true,
        options: [
          { value: 'post', label: 'A post (or a few)', hint: 'Product news, a story, an announcement' },
          { value: 'campaign', label: 'A campaign', hint: 'A series over weeks, with a goal to measure' },
        ],
      },
      {
        id: 'platforms',
        label: 'Platforms',
        type: 'multi',
        required: true,
        options: ['LinkedIn', 'Instagram', 'Facebook', 'X', 'TikTok', 'YouTube'],
      },
      {
        id: 'account',
        label: 'Whose account?',
        type: 'cards',
        required: true,
        options: [
          { value: 'yondr', label: 'Yondr company channels' },
          { value: 'personal', label: 'My or a leader’s profile' },
        ],
      },
      ...countFields('posts'),
      { id: 'post_count', label: 'How many posts?', type: 'number', min: 1, max: 50, retired: true },
      { id: 'post_date', label: 'Post date', type: 'date', weight: 2 },
      { id: 'tags', label: 'Accounts to tag, hashtags', type: 'text', weight: 1 },
      newMedia(),
      { id: 'content_idea', step: 'message', label: 'What should the posts say or show?', type: 'textarea', weight: 3 },
    ],
  },

  // ------------------------------------------------------------------ Events & field
  {
    id: 'trade_show',
    category: 'events',
    name: 'Trade show or conference kit',
    icon: 'tent',
    requiresApproval: true,
    summary: 'Everything for a booth: backdrop, table, banners, handouts, swag, demo pouches and lead capture.',
    keywords: [
      'trade show',
      'tradeshow',
      'conference',
      'booth',
      'exhibit',
      'expo',
      'kit',
      'table throw',
      'backdrop',
      'banner stand',
      'convention',
    ],
    deliverables:
      'Print-ready booth graphics and kit pieces to the exhibitor’s specs; marketing recommends the vendor and approves the printer’s proof; you arrange the printing.',
    fields: [
      { id: 'event_name', label: 'Event name', type: 'text', required: true, placeholder: 'e.g. ASCD Annual Conference' },
      { id: 'event_url', label: 'Event website', type: 'url', weight: 1 },
      { id: 'event_dates', label: 'Event dates', type: 'daterange', required: true },
      { id: 'location', label: 'City and venue', type: 'text', required: true },
      {
        id: 'booth_size',
        label: 'Booth size',
        type: 'cards',
        required: true,
        options: [
          { value: 'table', label: 'Tabletop' },
          { value: '10x10', label: '10×10 ft' },
          { value: '10x20', label: '10×20 ft' },
          { value: '20x20', label: '20×20 ft or island' },
          { value: 'unknown', label: 'Not sure yet' },
        ],
      },
      { id: 'booth_number', label: 'Booth number', type: 'text', weight: 1, width: 'half' },
      { id: 'attendance', label: 'Expected attendance', type: 'number', min: 0, weight: 1, width: 'half' },
      {
        id: 'kit_items',
        label: 'What do you need?',
        type: 'multi',
        required: true,
        options: [
          'Backdrop or booth graphics',
          'Table throw',
          'Banner stands',
          'Handouts or one-pagers',
          'Swag / giveaways',
          'Demo pouches and unlocking base',
          'Screen or video loop',
          'Lead capture (badge scanner or form)',
          'Booth staff shirts',
          'Signage for a talk',
          'Shipping cases',
        ],
      },
      {
        id: 'handout_qty',
        retired: true, // owner, 28 Dec 2026: printing happens outside the portal; only print specs that shape the design are asked
        label: 'How many handouts?',
        ...QUANTITY,
        weight: 1,
        showIf: { field: 'kit_items', in: ['Handouts or one-pagers'] },
      },
      {
        id: 'swag_qty',
        retired: true, // owner, 28 Dec 2026: printing happens outside the portal; only print specs that shape the design are asked
        label: 'How many giveaways?',
        ...QUANTITY,
        weight: 1,
        showIf: { field: 'kit_items', in: ['Swag / giveaways'] },
      },
      newMedia({ field: 'kit_items', in: ['Screen or video loop'] }),
      { id: 'ship_to', retired: true, label: 'Ship to (venue or advance warehouse)', type: 'address', required: true },
      {
        id: 'ship_by',
        retired: true, // owner, 28 Dec 2026: printing happens outside the portal; only print specs that shape the design are asked
        label: 'Must arrive by',
        type: 'date',
        required: true,
        help: 'Check the exhibitor manual for the advance-warehouse deadline.',
      },
      { id: 'exhibitor_manual', label: 'Exhibitor manual or booth specs', type: 'url', weight: 2 },
      // Owner, 30 Dec 2026: marketing approves the printer's proof for booths and large pieces, so it needs to know who prints.
      {
        id: 'printer',
        label: 'A printer or vendor you’d like to use, if any',
        help: 'Marketing recommends a vendor either way; tell us if you already have one in mind.',
        type: 'text',
        weight: 1,
      },
      { id: 'staff', retired: true, label: 'Who is staffing the booth?', type: 'text', weight: 1 },
      { id: 'budget', retired: true, label: 'Budget for the kit', type: 'money', weight: 2 },
      { id: 'cost_center', retired: true, label: 'Cost center or budget owner', type: 'text', weight: 2 },
      { id: 'return_shipping', retired: true, label: 'Need return shipping?', type: 'toggle', weight: 0 },
    ],
  },
  {
    id: 'event_support',
    category: 'events',
    name: 'Event or sponsorship support',
    icon: 'calendar',
    requiresApproval: true,
    summary: 'Hosting an event, a speaking slot, a sponsorship, or a customer or partner gathering.',
    keywords: [
      'event',
      'sponsorship',
      'sponsor',
      'speaking',
      'dinner',
      'roundtable',
      'meetup',
      'happy hour',
      'summit',
      'invite',
      'registration',
    ],
    deliverables: 'Event plan and the materials agreed: invitations, registration, signage, follow-up.',
    fields: [
      {
        id: 'event_kind',
        label: 'What kind of event?',
        type: 'cards',
        required: true,
        options: [
          { value: 'hosted', label: 'We are hosting' },
          { value: 'sponsor', label: 'We are sponsoring' },
          { value: 'speaking', label: 'Someone is speaking' },
          { value: 'customer', label: 'Customer or partner visit' },
        ],
      },
      { id: 'event_name', label: 'Event name', type: 'text', required: true },
      { id: 'event_dates', label: 'Event dates', type: 'daterange', required: true },
      { id: 'location', label: 'Location (or virtual)', type: 'text', required: true },
      { id: 'guests', label: 'Expected guests', type: 'number', min: 0, weight: 1 },
      {
        id: 'support_needed',
        label: 'What support do you need?',
        type: 'multi',
        required: true,
        options: [
          'Invitations',
          'Registration page',
          'Signage',
          'Presentation',
          'Swag',
          'Venue and catering',
          'Photography',
          'Social promotion',
          'Follow-up email',
        ],
      },
      {
        id: 'sponsorship_level',
        label: 'Sponsorship package and cost',
        type: 'text',
        required: true,
        showIf: { field: 'event_kind', equals: 'sponsor' },
      },
      { id: 'budget', label: 'Budget', type: 'money', weight: 2 },
      { id: 'cost_center', label: 'Cost center or budget owner', type: 'text', weight: 2 },
    ],
  },
  {
    id: 'swag',
    category: 'events',
    name: 'Swag and merchandise',
    icon: 'gift',
    requiresApproval: true,
    summary: 'Branded giveaways, apparel, customer gifts and kits.',
    keywords: ['swag', 'merch', 'merchandise', 'shirts', 't-shirts', 'apparel', 'giveaway', 'gift', 'stickers', 'promo', 'branded'],
    deliverables: 'Designed, ordered and shipped merchandise.',
    fields: [
      {
        id: 'swag_items',
        label: 'Items',
        type: 'multi',
        required: true,
        options: ['T-shirts', 'Hoodies or jackets', 'Hats', 'Stickers', 'Tote bags', 'Water bottles', 'Notebooks', 'Gift boxes', 'Other'],
      },
      { id: 'swag_qty', label: 'How many in total?', ...QUANTITY, required: true },
      {
        id: 'quantities',
        label: 'Sizes, and how many of each',
        type: 'textarea',
        weight: 2,
        placeholder: 'e.g. 50 tees: 10 S, 20 M, 15 L, 5 XL',
      },
      { id: 'recipients', label: 'Who is it for?', type: 'text', weight: 2 },
      { id: 'ship_to', label: 'Ship to', type: 'address', required: true },
      { id: 'budget', label: 'Budget', type: 'money', required: true },
      { id: 'cost_center', label: 'Cost center or budget owner', type: 'text', weight: 2 },
    ],
  },
  {
    id: 'webinar',
    category: 'events',
    name: 'Webinar or virtual event',
    icon: 'video',
    requiresApproval: true,
    summary: 'A webinar, virtual panel or online training: registration, promotion, slides and follow-up.',
    keywords: ['webinar', 'virtual', 'online event', 'zoom', 'panel', 'livestream', 'training', 'registration'],
    deliverables: 'Registration page, invitations, reminders, slides and the recording follow-up.',
    fields: [
      { id: 'webinar_title', label: 'Working title', type: 'text', required: true },
      { id: 'webinar_date', label: 'Date and time', type: 'text', required: true, placeholder: 'e.g. 12 March, 2pm ET' },
      { id: 'speakers', label: 'Speakers and moderator', type: 'textarea', required: true },
      {
        id: 'platform',
        label: 'Platform',
        type: 'select',
        weight: 1,
        options: ['Zoom Webinar', 'Google Meet', 'LinkedIn Live', 'Not sure'],
      },
      {
        id: 'webinar_support',
        label: 'What do you need?',
        type: 'multi',
        required: true,
        options: [
          'Registration page',
          'Invitation emails',
          'Social promotion',
          'Slides',
          'Run of show and moderation',
          'Recording and follow-up',
          'Paid promotion',
        ],
      },
      newMedia({ field: 'webinar_support', in: ['Recording and follow-up'] }),
      { id: 'registration_goal', label: 'Registration goal', type: 'number', min: 0, weight: 1 },
    ],
  },

  // ------------------------------------------------------------------ Video & photo
  {
    id: 'video',
    category: 'video',
    name: 'Video or animation',
    icon: 'film',
    requiresApproval: true,
    needsMediaRelease: true,
    summary: 'Testimonials, explainers, event recaps, social clips, animation and edits of existing footage.',
    keywords: [
      'video',
      'film',
      'animation',
      'motion',
      'explainer',
      'testimonial',
      'recap',
      'reel',
      'edit',
      'youtube',
      'clip',
      'b-roll',
      'gif',
    ],
    deliverables: 'Edited video in the lengths and aspect ratios listed, with captions.',
    fields: [
      {
        id: 'video_kind',
        label: 'What kind of video?',
        type: 'cards',
        required: true,
        options: [
          { value: 'testimonial', label: 'Testimonial' },
          { value: 'explainer', label: 'Explainer or how-to' },
          { value: 'recap', label: 'Event recap' },
          { value: 'social', label: 'Short social clip' },
          { value: 'animation', label: 'Animation or motion graphics' },
          { value: 'edit', label: 'Edit footage we have' },
        ],
      },
      {
        id: 'length',
        label: 'Length',
        type: 'select',
        required: true,
        options: ['Under 15 seconds', '15-30 seconds', '30-60 seconds', '1-3 minutes', '3+ minutes'],
      },
      {
        id: 'aspect',
        label: 'Aspect ratios',
        type: 'multi',
        weight: 2,
        options: ['16:9 (landscape)', '9:16 (vertical)', '1:1 (square)', '4:5'],
      },
      {
        id: 'shoot_needed',
        label: 'Do we need to film?',
        type: 'cards',
        required: true,
        options: [
          { value: 'yes', label: 'Yes, a shoot is needed' },
          { value: 'no', label: 'No, footage exists' },
        ],
        showIf: { field: 'video_kind', in: ['testimonial', 'explainer', 'recap', 'social'] },
      },
      {
        id: 'shoot_details',
        label: 'Shoot location, date and people on camera',
        type: 'textarea',
        required: true,
        showIf: { field: 'shoot_needed', equals: 'yes' },
        help: 'Anyone filmed must sign a release; filming in schools needs the school’s permission.',
      },
      { id: 'footage_link', label: 'Link to footage', type: 'url', required: true, showIf: { field: 'shoot_needed', equals: 'no' } },
      {
        id: 'where_shown',
        label: 'Where will it be shown?',
        type: 'multi',
        required: true,
        options: ['Website', 'Social', 'Paid ads', 'Sales meetings', 'Events', 'Internal', { value: 'Other', label: 'Something else' }],
        otherLabel: 'Where else will it be shown?',
      },
      { id: 'script', label: 'Script, story or key moments', type: 'textarea', weight: 3 },
      { id: 'budget', label: 'Budget (crew, music, travel)', type: 'money', weight: 1 },
    ],
  },
  {
    id: 'photography',
    category: 'video',
    name: 'Photography',
    icon: 'camera',
    requiresApproval: true,
    needsMediaRelease: true,
    summary: 'A photo shoot at a school, venue or event, headshots or product photography.',
    keywords: ['photo', 'photography', 'photoshoot', 'shoot', 'headshot', 'pictures', 'images', 'product photos', 'event photos'],
    deliverables: 'Edited photos in a shared folder, released for the uses listed.',
    fields: [
      {
        id: 'photo_kind',
        label: 'What kind of shoot?',
        type: 'cards',
        required: true,
        options: [
          { value: 'onsite', label: 'At a customer site' },
          { value: 'event', label: 'Event coverage' },
          { value: 'headshots', label: 'Headshots' },
          { value: 'product', label: 'Product' },
        ],
      },
      { id: 'location', label: 'Location', type: 'text', required: true },
      { id: 'shoot_date', label: 'Shoot date', type: 'date', required: true },
      {
        id: 'site_permission',
        label: 'Do we have permission to shoot there?',
        type: 'cards',
        required: true,
        showIf: { field: 'photo_kind', in: ['onsite', 'event'] },
        options: [
          { value: 'yes', label: 'Yes' },
          { value: 'pending', label: 'Asked, waiting' },
          { value: 'no', label: 'Not yet' },
        ],
        help: 'Photos of students need the school’s and families’ permission.',
      },
      { id: 'shot_list', label: 'Shot list', type: 'textarea', weight: 3 },
      { id: 'photo_count', label: 'Number of edited photos needed', type: 'number', min: 1, weight: 1 },
    ],
  },

  // ------------------------------------------------------------------ Research & PR
  {
    id: 'research',
    category: 'insights',
    name: 'Market or competitive research',
    icon: 'compass',
    requiresApproval: true,
    summary: 'Competitor analysis, market sizing, legislation tracking, customer surveys or research summaries.',
    keywords: ['research', 'competitor', 'competitive', 'market', 'survey', 'data', 'analysis', 'insights', 'legislation', 'tam', 'study'],
    deliverables: 'A short report or slides with sources.',
    fields: [
      { id: 'question', label: 'The question you need answered', type: 'textarea', required: true },
      { id: 'decision', label: 'What decision will it inform?', type: 'textarea', required: true },
      {
        id: 'research_kind',
        label: 'Type of research',
        type: 'multi',
        weight: 2,
        options: ['Competitors', 'Market size', 'Legislation and policy', 'Customer survey', 'Academic research summary', 'Other'],
      },
      { id: 'output', label: 'Preferred output', type: 'select', weight: 1, options: ['Short summary', 'Slides', 'Spreadsheet', 'Report'] },
    ],
  },
  {
    id: 'media_pr',
    category: 'insights',
    name: 'Media, PR or award submission',
    icon: 'award',
    requiresApproval: true,
    summary: 'A press opportunity, interview prep, media pitch, or an award or speaking submission.',
    keywords: [
      'media',
      'pr',
      'interview',
      'reporter',
      'journalist',
      'award',
      'nomination',
      'submission',
      'speaking',
      'call for papers',
      'pitch',
    ],
    deliverables: 'Talking points, pitch or submission, ready to send.',
    fields: [
      {
        id: 'pr_kind',
        label: 'What is it?',
        type: 'cards',
        required: true,
        options: [
          { value: 'interview', label: 'Interview or media request' },
          { value: 'pitch', label: 'Pitch a story' },
          { value: 'award', label: 'Award submission' },
          { value: 'speaking', label: 'Speaking submission' },
        ],
      },
      { id: 'outlet', label: 'Outlet, award or event', type: 'text', required: true },
      { id: 'deadline', label: 'Their deadline', type: 'date', required: true },
      {
        id: 'contact',
        label: 'Reporter or organizer contact',
        type: 'text',
        weight: 1,
        showIf: { field: 'pr_kind', in: ['interview', 'speaking'] },
      },
      { id: 'angle', label: 'Angle or story', type: 'textarea', weight: 3 },
      { id: 'spokesperson', label: 'Spokesperson', type: 'text', weight: 2 },
    ],
  },

  // ------------------------------------------------------------------ Other
  {
    id: 'other',
    category: 'other',
    name: 'Something else',
    icon: 'sparkle',
    requiresApproval: true,
    summary: 'Not on the list? Describe it and marketing will route it.',
    keywords: ['other', 'help', 'idea', 'question', 'misc', 'not sure', 'something else'],
    deliverables: 'Agreed with you once marketing has reviewed the request.',
    fields: [
      { id: 'description', label: 'Describe what you need', type: 'textarea', required: true },
      { id: 'format', label: 'What format do you picture?', type: 'text', weight: 2 },
      newMedia(),
      { id: 'budget', label: 'Budget, if any', type: 'money', weight: 1 },
    ],
  },
];

for (const t of TYPES) t.fields = withOther(t.fields);
export const TYPE_BY_ID = Object.fromEntries(TYPES.map((t) => [t.id, t]));

// ------------------------------------------------------------------ helpers (shared by browser and Worker)

const isEmpty = (v) =>
  v === undefined ||
  v === null ||
  v === '' ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => x === '' || x == null));

/**
 * Read a quantity answer: { unknown: true } for "Unknown / not sure yet", { n } for a whole number (also written as
 * text, "1,500" or "250 copies"), { n: null } for anything else (an older answer in words, such as "500–1000").
 * @param {any} v
 * @returns {{ unknown: boolean, n: number | null }}
 */
export function readQuantity(v) {
  if (typeof v === 'number') return { unknown: false, n: Number.isInteger(v) ? v : null };
  const t = String(v ?? '')
    .trim()
    .toLowerCase();
  if (t === QTY_UNKNOWN || /^(not sure( yet)?|unknown|unsure|tbc|tbd|don'?t know|n\/?a|\?+)\.?$/.test(t)) return { unknown: true, n: null };
  const m = t.replace(/(\d)[,\s](?=\d{3}\b)/g, '$1').match(/^(\d+)(\s*(copies|pieces|pcs|items|units|x))?\.?$/);
  return { unknown: false, n: m ? Number(m[1]) : null };
}
/**
 * The stored form of a quantity answer: QTY_UNKNOWN, a whole number, or (an older answer we can't read) the text as it
 * was, so nothing anyone wrote is lost.
 */
export function normalizeQuantity(v) {
  if (isEmpty(v)) return v;
  const q = readQuantity(v);
  return q.unknown ? QTY_UNKNOWN : q.n !== null ? q.n : typeof v === 'string' ? v.trim() : v;
}

/** Does a condition hold for these answers? */
export function holds(cond, answers) {
  if (!cond) return true;
  const v = answers[cond.field];
  if (cond.truthy) return !!v && !isEmpty(v);
  if ('equals' in cond) return v === cond.equals;
  if (cond.in) return Array.isArray(v) ? v.some((x) => cond.in.includes(x)) : cond.in.includes(v);
  return true;
}

/**
 * All questions for a type (base + type-specific) that apply to these answers. A `retired` question is never asked
 * again, but an earlier brief that answered it still shows the answer.
 */
export function visibleFields(type, answers) {
  return [...BASE_FIELDS, ...type.fields].filter((f) => holds(f.showIf, answers) && (!f.retired || !isEmpty(answers?.[f.id])));
}
/** The questions to ask now (not retired). */
export const askedFields = (type, answers) => visibleFields(type, answers).filter((f) => !f.retired && !f.assist);

function optValues(f) {
  return (f.options || []).map((o) => (typeof o === 'string' ? o : o.value));
}
const URL_RE = /^https?:\/\/[^\s.]+\.[^\s]+$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Check one answer. Returns an error message or ''. */
export function fieldError(f, v) {
  if (isEmpty(v)) return f.required ? 'This one is needed.' : '';
  switch (f.type) {
    case 'text':
    case 'textarea':
      if (typeof v !== 'string') return 'Enter text.';
      if (f.maxLength && v.length > f.maxLength) return `Keep it under ${f.maxLength} characters.`;
      return '';
    case 'select':
    case 'cards':
      return [...optValues(f), ...(f.retiredOptions || [])].includes(v) ? '' : 'Choose one of the options.';
    case 'multi':
      return Array.isArray(v) && v.every((x) => optValues(f).includes(x) || (f.retiredOptions || []).includes(x))
        ? ''
        : 'Choose from the options.';
    case 'date':
      return DATE_RE.test(v) ? '' : 'Enter a date.';
    case 'daterange':
      if (!v || !DATE_RE.test(v.start || '') || !DATE_RE.test(v.end || '')) return 'Enter a start and end date.';
      return v.end < v.start ? 'The end date is before the start.' : '';
    case 'number':
    case 'money': {
      const n = Number(v);
      if (!Number.isFinite(n)) return 'Enter a number.';
      if (f.min !== undefined && n < f.min) return `At least ${f.min}.`;
      if (f.max !== undefined && n > f.max) return `At most ${f.max}.`;
      return '';
    }
    case 'quantity': {
      const q = readQuantity(v);
      if (q.unknown) return '';
      if (q.n === null) return 'Enter a whole number, or choose Unknown.';
      if (f.min !== undefined && q.n < f.min) return `At least ${f.min.toLocaleString('en-US')}, or choose Unknown.`;
      if (f.max !== undefined && q.n > f.max) return `At most ${f.max.toLocaleString('en-US')}.`;
      return '';
    }
    case 'url':
      return URL_RE.test(String(v).trim()) ? '' : 'Enter a full link starting with https://';
    case 'links':
      return Array.isArray(v) && v.every((x) => URL_RE.test(String(x).trim())) ? '' : 'Each link should start with https://';
    case 'toggle':
      return typeof v === 'boolean' ? '' : 'Choose yes or no.';
    case 'address':
      if (typeof v !== 'object') return 'Enter an address.';
      return v.line1 && v.city && v.country ? '' : 'Add at least the street, city and country.';
    default:
      return '';
  }
}

/** Validate a whole brief. Returns { field: message } for every problem. */
export function validateBrief(type, answers) {
  /** @type {Record<string,string>} */
  const errors = {};
  for (const f of visibleFields(type, answers)) {
    const e = fieldError(f.retired ? { ...f, required: false } : f, answers[f.id]);
    if (e) errors[f.id] = e;
  }
  return errors;
}

/** Keep only answers to questions that apply, so hidden answers don't linger in a brief. */
export function cleanBrief(type, answers) {
  const out = {};
  for (const f of visibleFields(type, answers))
    if (!isEmpty(answers[f.id])) out[f.id] = f.type === 'quantity' ? normalizeQuantity(answers[f.id]) : answers[f.id];
  return out;
}

/**
 * How complete the brief is, 0-100, plus tips for the most valuable missing answers.
 * Required answers weigh 3, optional ones their weight; reference files or links add a little.
 */
export function briefScore(type, answers, { refs = 0, title = '', dueDate = '' } = {}) {
  let total = 0,
    got = 0;
  const tips = [];
  for (const f of visibleFields(type, answers)) {
    if (f.retired) continue;
    const w = f.required ? 3 : (f.weight ?? 1);
    if (!w) continue;
    total += w;
    const v = answers[f.id];
    if (!isEmpty(v) && !fieldError(f, v)) {
      // Very short answers to open questions count half.
      const thin = f.type === 'textarea' && typeof v === 'string' && v.trim().length < 40;
      got += thin ? w / 2 : w;
      if (thin && w >= 2) tips.push({ field: f.id, weight: w / 2, text: `Add a little more detail to “${f.label}”.` });
    } else if (!f.required && w >= 2) {
      tips.push({ field: f.id, weight: w, text: `Answer “${f.label}” to save a round of questions.` });
    }
  }
  total += 4;
  if (title.trim().length >= 6) got += 1;
  if (dueDate) got += 1;
  if (refs > 0) got += 2;
  else
    tips.push({
      field: 'references',
      weight: 2,
      text: 'Attach examples, drafts or links: they are the fastest way to show what you mean.',
    });
  tips.sort((a, b) => b.weight - a.weight);
  return { score: Math.round((got / total) * 100), tips: tips.slice(0, 3) };
}

/** Add business days (Mon-Fri) to a YYYY-MM-DD date. */
export function addBusinessDays(fromYmd, days) {
  const d = new Date(fromYmd + 'T12:00:00Z');
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (isWorkingDay(d.toISOString().slice(0, 10))) left--;
  }
  return d.toISOString().slice(0, 10);
}

/** Business days between two YYYY-MM-DD dates (positive when `to` is later). */
export function businessDaysBetween(fromYmd, toYmd) {
  const a = new Date(fromYmd + 'T12:00:00Z'),
    b = new Date(toYmd + 'T12:00:00Z');
  const sign = b >= a ? 1 : -1;
  const [lo, hi] = sign > 0 ? [a, b] : [b, a];
  let n = 0;
  const d = new Date(lo);
  while (d < hi) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (isWorkingDay(d.toISOString().slice(0, 10))) n++;
  }
  return n * sign;
}

/** Simple search over the catalog: name, summary and keywords; best matches first. */
export function searchTypes(q, types = TYPES) {
  const words = String(q || '')
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return types;
  return types
    .map((t) => {
      const hay = [t.name, t.summary, ...t.keywords].join(' ').toLowerCase();
      let s = 0;
      for (const w of words) {
        if (t.keywords.some((k) => k === w)) s += 5;
        else if (t.keywords.some((k) => k.startsWith(w))) s += 3;
        else if (t.name.toLowerCase().includes(w)) s += 3;
        else if (hay.includes(w)) s += 1;
        else return { t, s: -1 };
      }
      return { t, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.t);
}

// Everyday words that mean the same thing as a catalog keyword (the intent search on Home).
const SYNONYMS = {
  flier: 'flyer',
  leaflet: 'flyer',
  handouts: 'handout',
  pamphlet: 'brochure',
  slide: 'slides',
  slidedeck: 'deck',
  powerpoint: 'powerpoint',
  vid: 'video',
  clip: 'video',
  reel: 'video',
  photos: 'photo',
  picture: 'photo',
  posters: 'poster',
  banners: 'banner',
  signs: 'sign',
  ads: 'ad',
  advert: 'ad',
  advertising: 'ad',
  emails: 'email',
  newsletters: 'newsletter',
  webpage: 'page',
  booth: 'booth',
  conference: 'conference',
  logo: 'logo',
  logos: 'logo',
  template: 'template',
  templates: 'template',
  shirt: 'shirts',
  tshirt: 't-shirts',
  posts: 'post',
};
const STOP = new Set(
  'a an and the for of to in on at by with from my our we i me need needs want would like some new please about into this that it is be can help make create get do some few any'.split(
    ' ',
  ),
);
const norm = (w) => {
  const x = w.replace(/[^a-z0-9-]/g, '');
  if (SYNONYMS[x]) return SYNONYMS[x];
  return x.length > 3 && x.endsWith('s') && !x.endsWith('ss') ? x.slice(0, -1) : x;
};

/**
 * Forgiving intent search for Home: "flyer for back to school night" → the closest types, best first.
 * Unlike searchTypes, not every word has to match: stop words are ignored, plurals and everyday synonyms count, and
 * multi-word keywords ("trade show") match as phrases. Returns at most `limit` types with a score above zero.
 */
export function suggestTypes(q, types = TYPES, limit = 3) {
  const text =
    ' ' +
    String(q || '')
      .toLowerCase()
      .replace(/[^a-z0-9 -]/g, ' ')
      .replace(/\s+/g, ' ') +
    ' ';
  const words = text
    .trim()
    .split(' ')
    .filter((w) => w && !STOP.has(w))
    .map(norm)
    .filter((w) => w.length > 1);
  if (!words.length) return [];
  return types
    .filter((t) => t.id !== 'other')
    .map((t) => {
      let s = 0;
      const kws = t.keywords.map((k) => k.toLowerCase());
      for (const k of kws) if (k.includes(' ') && text.includes(' ' + k + ' ')) s += 8;
      const name = t.name.toLowerCase();
      const hay = [name, t.summary.toLowerCase(), ...kws].join(' ');
      for (const w of words) {
        if (kws.includes(w)) s += 6;
        else if (w.length >= 3 && kws.some((k) => k.split(/[\s-]/).includes(w))) s += 4;
        else if (w.length >= 4 && kws.some((k) => k.startsWith(w))) s += 3;
        else if (w.length >= 3 && new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}`).test(name)) s += 3;
        else if (w.length >= 4 && hay.includes(w)) s += 1;
      }
      return { t, s };
    })
    .filter((x) => x.s >= 3)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.t);
}

/**
 * The types for a department or vertical, ready for per-department portals later: a type with no `departments`
 * (or `verticals`) tag is for everyone. Today nothing is tagged, so every type shows.
 * @param {{ department?: string, vertical?: string }} [filter]
 */
export function typesFor(filter = {}, types = TYPES) {
  const ok = (tags, v) => !v || !Array.isArray(tags) || !tags.length || tags.includes(v);
  return types.filter((t) => ok(t.departments, filter.department) && ok(t.verticals, filter.vertical));
}

// Rough seconds a person needs per kind of question (reading, choosing, typing a typical answer).
const SECONDS = {
  text: 20,
  textarea: 45,
  select: 8,
  cards: 6,
  multi: 10,
  date: 10,
  daterange: 15,
  number: 8,
  quantity: 8,
  money: 8,
  url: 15,
  links: 15,
  toggle: 4,
  address: 60,
};
/** About how long these questions take, in seconds (for "About 3 min left"). */
export function estimateSeconds(fields) {
  return fields.reduce((n, f) => n + (f.assist ? 0 : (SECONDS[f.type] ?? 15)), 0);
}

/** A readable version of an answer, for summaries, emails and exports. */
export function formatAnswer(f, v) {
  if (isEmpty(v)) return '';
  const label = (x) => {
    const o = (f.options || []).find((o) => (typeof o === 'string' ? o : o.value) === x);
    return o ? (typeof o === 'string' ? o : o.label) : String(x);
  };
  switch (f.type) {
    case 'select':
    case 'cards':
      return label(v);
    case 'multi':
      return v.map(label).join(', ');
    case 'toggle':
      return v ? 'Yes' : 'No';
    case 'daterange':
      return `${v.start} to ${v.end}`;
    case 'money':
      return '$' + Number(v).toLocaleString('en-US');
    case 'quantity': {
      const q = readQuantity(v);
      return q.unknown ? 'Unknown' : q.n !== null ? q.n.toLocaleString('en-US') : String(v).trim();
    }
    case 'links':
      return v.join('\n');
    case 'address':
      return [v.name, v.line1, v.line2, [v.city, v.region, v.postal].filter(Boolean).join(' '), v.country, v.phone]
        .filter(Boolean)
        .join('\n');
    default:
      return String(v);
  }
}

// ------------------------------------------------------------------ "Something else", old briefs, regions, tips

/** The value of a question's "Something else" option, if it has one. */
export function otherValue(f) {
  return optValues(f).find((v) => v === 'other' || v === 'Other');
}
/**
 * After every question with a "Something else" option, a required text question for what it is, shown only when
 * that option is chosen. Its id is `<id>_other` (stable: stored in briefs).
 * @param {Field[]} fields
 * @returns {Field[]}
 */
function withOther(fields) {
  const out = [];
  for (const f of fields) {
    out.push(f);
    const o = !f.retired && ['cards', 'select', 'multi'].includes(f.type) ? otherValue(f) : undefined;
    if (!o) continue;
    out.push({
      id: `${f.id}_other`,
      ...(f.step ? { step: f.step } : {}),
      label: f.otherLabel || (f.type === 'multi' ? 'What else? Tell us' : 'What is it? Tell us'),
      type: 'text',
      required: true,
      maxLength: 200,
      otherOf: f.id,
      showIf: { field: f.id, in: [o] },
    });
  }
  return out;
}

/**
 * Bring an older brief up to today's questions, so drafts and requests written before a change still open and show
 * everything: a retired question with `movedTo` hands its answer to that question (text joined, links merged),
 * answers that are no longer offered (`retiredOptions`) are dropped from multi-choice questions, and quantities written
 * as text become numbers or Unknown (normalizeQuantity; words we can't read stay, for the person to replace). Pure.
 * @returns {{ brief: Record<string, any>, changed: boolean }}
 */
export function migrateBrief(type, brief) {
  const b = { ...(brief || {}) };
  let changed = false;
  for (const f of type.fields) {
    if (f.retired && f.movedTo && !isEmpty(b[f.id])) {
      const to = [...BASE_FIELDS, ...type.fields].find((x) => x.id === f.movedTo);
      const v = b[f.id];
      if (to?.type === 'links') b[to.id] = [...new Set([...(Array.isArray(b[to.id]) ? b[to.id] : []), ...(Array.isArray(v) ? v : [v])])];
      else b[to.id] = [b[to.id], v].filter((x) => typeof x === 'string' && x.trim()).join('\n\n');
      delete b[f.id];
      changed = true;
    }
    if (f.type === 'quantity' && !isEmpty(b[f.id])) {
      const q = normalizeQuantity(b[f.id]);
      if (q !== b[f.id]) {
        b[f.id] = q;
        changed = true;
      }
    }
    if (f.retiredOptions && Array.isArray(b[f.id])) {
      const kept = b[f.id].filter((x) => !f.retiredOptions.includes(x));
      if (kept.length !== b[f.id].length) {
        if (kept.length) b[f.id] = kept;
        else delete b[f.id];
        changed = true;
      }
    }
  }
  return { brief: b, changed };
}

// Which "Which regions will it be used in?" options to pre-select from the requester's region (their profile, or the
// company directory). The profile's region is free text ("Your sales region or territory"), so each row lists the
// region names that mean that option, compared as whole words, ignoring case. A region that matches no row
// pre-selects nothing. Approved by the owner for now (10 Dec 2026); more detail (states, cities) comes later, with
// better directory data.
export const REGION_DEFAULTS = [
  {
    regions: ['United States'],
    names: [
      'united states',
      'usa',
      'us',
      'u.s.',
      'america',
      'north america',
      'west',
      'east',
      'northeast',
      'southeast',
      'midwest',
      'southwest',
      'northwest',
      'mid-atlantic',
      'west coast',
      'east coast',
    ],
    exact: ['west', 'east', 'northeast', 'southeast', 'midwest', 'southwest', 'northwest', 'mid-atlantic', 'west coast', 'east coast'],
  },
  {
    regions: ['United Kingdom & Ireland'],
    names: [
      'uk',
      'united kingdom',
      'great britain',
      'britain',
      'england',
      'scotland',
      'wales',
      'northern ireland',
      'ireland',
      'uk & ireland',
      'uk and ireland',
      'uki',
    ],
  },
  { regions: ['Europe'], names: ['europe', 'eu', 'emea'] },
  { regions: ['Global'], names: ['global', 'worldwide'] },
];
// US states, for territories written as states ("MI/IL", "North TX/OK", "So CA", "Colorado/Utah"; org charts, Dec
// 2026). Conservative: a territory counts as the United States only when every part of it is a state, as an upper-case
// two-letter code or a full name (Georgia's name is left out: it is also a country; "GA" counts). Parts may start with
// a direction ("North TX", "So CA").
const US_STATE_CODES =
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(
    ' ',
  );
const US_STATE_NAMES = [
  'alabama',
  'alaska',
  'arizona',
  'arkansas',
  'california',
  'colorado',
  'connecticut',
  'delaware',
  'florida',
  'hawaii',
  'idaho',
  'illinois',
  'indiana',
  'iowa',
  'kansas',
  'kentucky',
  'louisiana',
  'maine',
  'maryland',
  'massachusetts',
  'michigan',
  'minnesota',
  'mississippi',
  'missouri',
  'montana',
  'nebraska',
  'nevada',
  'new hampshire',
  'new jersey',
  'new mexico',
  'new york',
  'north carolina',
  'north dakota',
  'ohio',
  'oklahoma',
  'oregon',
  'pennsylvania',
  'rhode island',
  'south carolina',
  'south dakota',
  'tennessee',
  'texas',
  'utah',
  'vermont',
  'virginia',
  'washington',
  'west virginia',
  'wisconsin',
  'wyoming',
];
const DIRECTION = /^(?:north|south|east|west|central|northern|southern|eastern|western|so|no|upstate|downstate)\.?\s+/i;
/**
 * Is this territory only US states?
 * @param {string} territory
 */
export function onlyUsStates(territory) {
  const parts = String(territory || '')
    .split(/\s*(?:\/|,|;|&|\+|\band\b)\s*/i)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length) return false;
  return parts.every((x) => {
    // A full state name first ("North Carolina", "West Virginia"), then a direction in front of a state ("North TX").
    if (US_STATE_NAMES.includes(x.toLowerCase().replace(/\s+/g, ' '))) return true;
    const y = x.replace(DIRECTION, '');
    return US_STATE_CODES.includes(y) || US_STATE_NAMES.includes(y.toLowerCase().replace(/\s+/g, ' '));
  });
}
/**
 * The region options to pre-select for a requester's region ('' or unknown → none). Their territory (states) counts
 * too, when the region alone doesn't say.
 * @param {string} region
 * @param {string} [territory]
 * @returns {string[]}
 */
export function regionsFor(region, territory = '') {
  if (territory && !regionsFor(region).length) return onlyUsStates(territory) ? ['United States'] : regionsFor(territory);
  if (onlyUsStates(region)) return ['United States'];
  const r = String(region || '')
    .toLowerCase()
    .replace(/[^a-z0-9.&\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!r) return [];
  const words = ` ${r} `;
  const out = new Set();
  for (const row of REGION_DEFAULTS)
    for (const n of row.names) {
      // Compass names ("West") count only as the whole region, so "Western Europe" isn't read as the US.
      const hit = row.exact?.includes(n) ? r === n : words.includes(` ${n} `);
      if (hit) row.regions.forEach((x) => out.add(x));
    }
  return [...out];
}

// ------------------------------------------------------------------ media releases
// Owner, 11 Dec 2026: "make it mandatory for the requestor to upload the correct media release before we can create
// any video or photography assets." THE LIST of work that makes new photography or video, so needs signed media
// releases (README "Media releases"). Each rule: a whole type (`needsMediaRelease: true` on the type), a type when its
// answers say so, or the shared `new_media` question ("Will we film or photograph people for this?") answered Yes.
// Add a rule here to cover more work; the brief, the submit check and the verify gate all follow it.
/** @type {{ type?: string, field?: string, when?: (a: any) => boolean, why: string }[]} */
export const MEDIA_RELEASE_RULES = [
  { type: 'video', why: 'Video or animation' },
  { type: 'photography', why: 'Photography' },
  {
    type: 'case_study',
    when: (a) => any(a.formats, ['Video']) || a.photos_available === 'No, we need a shoot',
    why: 'A video or a new photo shoot for the case study',
  },
  { type: 'event_support', when: (a) => any(a.support_needed, ['Photography']), why: 'Event photography' },
  { field: 'new_media', when: (a) => a.new_media === 'yes', why: 'New photos or video' },
];
// The choice for work where nobody identifiable appears (a product-only shot, a pure animation): no release needed,
// and the approver and marketing see it flagged.
export const RELEASE_NONE_LABEL = 'No identifiable people or private locations';
// Signed releases: PDF or a photo of the signed page.
export const RELEASE_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
export const RELEASE_FILE_ACCEPT =
  '.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif';
// Official templates: PDF or Word.
export const TEMPLATE_FILE_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
];
export const TEMPLATE_FILE_ACCEPT = '.pdf,.docx,.doc,' + TEMPLATE_FILE_TYPES.join(',');

/**
 * Does this brief make new photography or video, so it needs signed media releases? Pure (browser and Worker).
 * @returns {{ needed: boolean, why: string }}
 */
export function mediaReleaseNeeded(type, answers) {
  if (!type) return { needed: false, why: '' };
  const a = answers || {};
  for (const r of MEDIA_RELEASE_RULES) {
    if (r.type && r.type !== type.id) continue;
    if (r.type && !r.when && !type.needsMediaRelease) continue;
    if (r.field) {
      const f = type.fields.find((x) => x.id === r.field);
      if (!f || !holds(f.showIf, a)) continue;
    }
    if (!r.when || r.when(a)) return { needed: true, why: r.why };
  }
  return { needed: false, why: '' };
}

// ------------------------------------------------------------------ tips
// Short tips beside each step that change with the kind of work, the requester's vertical, the step and what has been
// filled in so far. Plain advice in Yondr's voice: no statistics, no claims, nothing a requester could take as a rule
// that isn't one. `when(answers, ctx)` decides if a tip applies now; `field` lets the tip jump to the question.
// The most specific tips that apply come first (a type beats a vertical beats a category beats a general tip).
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const any = (v, xs) => (Array.isArray(v) ? v.some((x) => xs.includes(x)) : xs.includes(v));
const PRINTED = (a, c) =>
  ['print_signage', 'swag', 'trade_show'].includes(c.type.id) || any(a.usage, ['Printed']) || any(a.where_used, ['Print']);
/** @type {{ step: string, text: string, types?: string[], categories?: string[], verticals?: string[], field?: string, when?: (a: any, c: any) => boolean }[]} */
export const TIPS = [
  // Goal
  {
    step: 'goal',
    field: 'objective',
    when: (a) => !text(a.objective),
    text: 'Start with the problem, not the format: what should change once people have seen it?',
  },
  {
    step: 'goal',
    field: 'objective',
    when: (a) => text(a.objective).length > 0 && text(a.objective).length < 90,
    text: 'Add a line on why it matters now. It helps your manager approve it quickly.',
  },
  {
    step: 'goal',
    field: 'audience',
    when: (a) => isEmpty(a.audience),
    text: 'Pick the people who will actually see it. Marketing writes differently for each.',
  },
  {
    step: 'goal',
    verticals: ['Education'],
    text: 'For schools, say whether staff, students or families will read it. Each needs a different tone.',
  },
  { step: 'goal', verticals: ['Entertainment'], text: 'For venues and artists, say whether fans or the venue team will see it first.' },
  {
    step: 'goal',
    verticals: ['Commercial'],
    text: 'For workplaces and courts, say who on their side will read it. A facilities team and a judge need different words.',
  },
  { step: 'goal', verticals: ['Special Events'], text: 'Name the event, so marketing can match its look and timing.' },
  { step: 'goal', types: ['presentation'], text: 'Say who will be in the room and what you want them to decide.' },
  { step: 'goal', types: ['paid_ads'], text: 'Name the one thing you want people to do after seeing the ad.' },
  { step: 'goal', types: ['case_study'], text: 'Say what changed for the customer. That change is the story.' },
  {
    step: 'goal',
    types: ['press_release', 'media_pr'],
    text: 'Say why a reporter would care. If it isn’t news to them yet, marketing can help find the angle.',
  },
  // Details
  { step: 'details', text: 'Skip what you don’t know. Marketing will ask, and a blank is better than a guess.' },
  {
    step: 'details',
    types: ['presentation', 'collateral'],
    field: 'adapt_existing',
    when: (a) => !a.adapt_existing,
    text: 'Have something close already? Link it and the designer can start from it.',
  },
  {
    step: 'details',
    types: ['graphic_design'],
    field: 'sizes',
    when: (a) => any(a.where_used, ['Social']) && !text(a.sizes),
    text: 'For social, say which platforms. Each has its own sizes.',
  },
  {
    step: 'details',
    types: ['graphic_design'],
    field: 'sizes',
    when: (a) => !text(a.sizes),
    text: 'Not sure of the sizes? Say where it will appear and the designer will choose.',
  },
  {
    step: 'details',
    types: ['paid_ads', 'print_signage', 'swag', 'trade_show', 'event_support'],
    field: 'cost_center',
    when: (a) => !text(a.cost_center),
    text: 'Know whose budget pays for it? Add them now and save a round of emails.',
  },
  { step: 'details', types: ['video'], field: 'footage_link', text: 'Have footage already? A link can save a shoot.' },
  { step: 'details', types: ['social_media'], text: 'Planning to tag a partner or a school? Check they’re happy to be tagged first.' },
  { step: 'details', when: PRINTED, text: 'Printed? Give the print size and any printer’s template: marketing designs to those specs.' },
  {
    step: 'details',
    field: 'media_release',
    when: (a, c) => mediaReleaseNeeded(c.type, a).needed,
    text: 'Everyone who appears signs a media release (or their parent or guardian). Upload the signed copies here, so work can start as soon as it’s approved.',
  },
  {
    step: 'details',
    when: (a, c) => mediaReleaseNeeded(c.type, a).needed && !c.releaseTemplates,
    text: 'Don’t have the form yet? Ask the Operations team for the current media release form.',
  },
  // Message
  {
    step: 'message',
    field: 'key_message',
    when: (a) => !text(a.key_message),
    text: 'Write the takeaway as one sentence someone could repeat to a friend.',
  },
  {
    step: 'message',
    field: 'must_include',
    when: (a) => !text(a.must_include),
    text: 'Paste the exact words, numbers or legal lines it must have. Marketing can’t guess those.',
  },
  {
    step: 'message',
    field: 'must_include',
    when: (a) => /\d/.test(text(a.must_include) + text(a.key_message)),
    text: 'Numbers and claims need a source. Add a link so marketing can check them.',
  },
  {
    step: 'message',
    types: ['presentation'],
    field: 'outline',
    text: 'A rough list of slides is enough. The order matters more than the wording.',
  },
  { step: 'message', verticals: ['Education'], text: 'Writing for families? Plain words and one clear next step.' },
  // Examples
  {
    step: 'references',
    when: (a, c) => !c.files && isEmpty(a.reference_links),
    text: 'One example you like says more than a paragraph. A screenshot is fine.',
  },
  {
    step: 'references',
    when: (a, c) => c.files > 0,
    text: 'Say why each file is here, so the designer knows what to use and what is just for reference.',
  },
  { step: 'references', categories: ['design', 'sales'], text: 'An example you don’t like helps too. Say so in its note.' },
  {
    step: 'references',
    types: ['brand_assets'],
    when: (a) => any(a.assets_needed, ['Co-branded logo (with a partner)']),
    text: 'Attach the partner’s logo in the best quality you have: SVG, EPS or PDF if they can send it.',
  },
  // Timing
  {
    step: 'timing',
    field: 'due_date',
    when: (a, c) => !c.dueDate,
    text: 'Pick the date you need it in hand, not the date of the event. Leave time to review it.',
  },
  {
    step: 'timing',
    field: 'due_reason',
    when: (a, c) => !!c.dueDate && !!c.today && businessDaysBetween(c.today, c.dueDate) <= 5 && !text(a.due_reason),
    text: 'That’s soon. Say why in “Why that date?” so your manager and marketing can plan around it.',
  },
  {
    step: 'timing',
    field: 'due_reason',
    when: (a, c) => !!c.dueDate && !text(a.due_reason),
    text: 'A reason for the date helps marketing plan, and tells your manager what’s at stake.',
  },
  {
    step: 'timing',
    when: PRINTED,
    text: 'The date is when you need the print-ready files. Printing happens outside the portal, so leave the printer time after it.',
  },
  // Summary
  { step: 'summary', text: 'Read it as your manager would. If anything would raise a question, answer it now.' },
];
/**
 * The tips for a step now, most specific first.
 * @param {{ type: any, step: string, answers?: any, vertical?: string, files?: number, dueDate?: string, today?: string, releaseTemplates?: number }} c
 * @param {number} [limit]
 * @returns {{ text: string, field?: string }[]}
 */
export function tipsFor(c, limit = 2) {
  const a = c.answers || {};
  const ctx = { ...c, files: c.files || 0 };
  return TIPS.filter(
    (t) =>
      t.step === c.step &&
      (!t.types || t.types.includes(c.type.id)) &&
      (!t.categories || t.categories.includes(c.type.category)) &&
      (!t.verticals || t.verticals.includes(c.vertical || '')) &&
      (!t.when || t.when(a, ctx)),
  )
    .map((t, i) => ({ t, i, s: (t.types ? 8 : 0) + (t.verticals ? 4 : 0) + (t.categories ? 2 : 0) + (t.when ? 1 : 0) }))
    .sort((x, y) => y.s - x.s || x.i - y.i)
    .filter(({ t }, i, all) => !t.field || all.findIndex((x) => x.t.field === t.field) === i) // one tip per question
    .slice(0, limit)
    .map(({ t }) => ({ text: t.text, ...(t.field ? { field: t.field } : {}) }));
}
