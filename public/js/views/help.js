// Help: how requests move, what each role does, how timing works and FAQs.

import { store, loadSettings } from '../lib/store.js';
import { html, icon, setTitle } from '../lib/ui.js';
import { CATEGORIES, TYPES } from '../shared/catalog.js';
import { STATUSES } from '../shared/workflow.js';

const FAQ = [
  [
    'Who approves my request?',
    'Your direct manager, shown under “Your details” on the first step of a brief and on My account. If they’re wrong, choose “Suggest a change”: a marketing admin approves it, and until then your requests go to the manager you have. Some verticals have one approver for all their requests (see the next question). Some quick requests, like brand files and internal communications, don’t need approval.',
  ],
  [
    'Why is someone other than my manager approving my request?',
    'Some verticals have one approver for all their requests, set by the marketing admins in People & routing → Process → Approver by vertical; their requests go to that person instead of your manager. Which vertical a request belongs to: the audiences you pick in the brief, when they all point to one vertical (for example Workplaces or Hospitality for Commercial, Productions for Entertainment); otherwise your own vertical, shown under “Your details” (worked out from the staff directory; Inside Team means none of the four verticals, so your manager approves). The brief shows who will approve before you submit. If you are that vertical’s approver, your manager approves your request. Verticals without a named approver keep manager approval.',
  ],
  [
    'Where do my vertical and department come from?',
    'From the staff directory: your job title, your team and who you report to. Your vertical is Education, Entertainment, Commercial, Special Events, or Inside Team if you work in none of those, and it decides who approves some requests, so you can’t change it yourself: if it’s wrong, choose “Not right? Let us know” under “Your details” and a marketing admin checks it. Your department is filled in for you the same way; change it on My account if it isn’t right.',
  ],
  [
    'What if an option doesn’t fit?',
    'Choose “Something else” and say what it is in the box that appears. Marketing reads it with the rest of your brief.',
  ],
  [
    'Why does the portal ask before I upload some files?',
    'If the same file is already on a request you can open, we show it and ask whether to upload it again, so the designer doesn’t get two copies. You can always upload it anyway. Files are matched by their contents, not their names: a renamed copy is still the same file, and a different file with the same name isn’t.',
  ],
  [
    'What does “We already have this in the Asset Library” mean?',
    'The file you added is exactly a file in the Yondr Asset Library (matched by its contents, not its name). Choose “Use the library asset” and your request links to it instead of carrying a copy; the team opens it in the library. If you changed the file, choose “Upload anyway” so they get your version. If the library has it somewhere you can’t see, we say so and use our copy.',
  ],
  [
    'What is the “Yondr Tasks” box on my request?',
    'Once your request is approved, the marketing team plans the work as a project in Yondr Tasks, with your brief and files. The box shows how far along it is: the status, how much is done, the next due date and a link to open it in Tasks. If you can’t see the project in Tasks, the box shows your request’s own status instead. When everything in Tasks is done, the person working on it sends you the work here for review, as usual.',
  ],
  [
    'Why does my video or photo request ask for a media release?',
    'Before we film or photograph anyone, everyone who appears signs a media release (or their parent or guardian). On the brief, download the form that applies, upload the signed copies and confirm they’re signed. If no identifiable people or private locations appear (a product-only shot, a pure animation), choose that and say why. A draft saves without it, but you can’t submit until it’s there. The marketing team checks it’s the right release before work starts; if it isn’t, they tell you which one is needed. No form on the brief yet? Ask the Operations team for the current media release form. Only you, your approver, the person doing the work and marketing leads can open the signed releases.',
  ],
  [
    'How do I know when my request will be ready?',
    'When someone in marketing starts your request, they estimate the date it will be ready. You see that date on the request and get a notification, and again if the estimate changes. If it is later than the date you asked for, it is flagged so you can talk it through in the request.',
  ],
  [
    'Marketing asked me a question. What happens to my request?',
    'If the question pauses work, the request shows “Question for requester” and waits on you. Answer it in the request (reply to the question) and work carries on automatically.',
  ],
  [
    'How do I see where my request is?',
    'Home lists your requests with a five-step tracker (Submitted, Approved, In progress, Ready for your review, Done), who is working on it, the due date, and anything you need to do, such as “Answer 1 question”. Open a request for the dates of each step and the whole conversation. You also get a notification at every step.',
  ],
  [
    'What are projects?',
    'A project groups related requests, like everything for one event: a flyer, a parent email and social posts. Choose “Part of a project?” on the first step of a brief, or start one under Projects. A project page shows every request in it, how many are done, and one timeline of updates. “Add a request to this project” starts a brief with the project’s goal and audience filled in.',
  ],
  [
    'Nothing has happened on my request for a while. What can I do?',
    'Open it and choose “Ask for an update”. Whoever has it (your approver, the person working on it, or the marketing leads) is told straight away, and your note shows in the conversation. Requests that have gone quiet say “No update for n days” in Your work and on Home.',
  ],
  [
    'What is “Describe it in your own words”?',
    'An optional shortcut on the first step of a brief: write or paste a paragraph about what you need, and the portal suggests answers to the questions from your words. You use, edit or skip each one; nothing is added until you choose it, and nothing is invented. The paragraph is kept with your brief for the designer.',
  ],
  [
    'How long does a brief take?',
    'A few minutes. The brief asks only the questions that matter for the kind of work, one short step at a time (the steps stay at the top as you scroll, so you can jump between them), and shows about how long is left. Tips on each step change with what you’ve filled in. Drafts save as you type, so you can stop and pick it up later from Home.',
  ],
  [
    'Where are ads reviewed?',
    'Ad creative is reviewed in the ad library (ads.overyondrdev.com). The ad request here links to it; once you’re happy, accept the request here to close it.',
  ],
  [
    'Can I change my request after submitting it?',
    'Yes, until marketing starts work: edit the brief from the request page. After that, add a comment so the person working on it sees the change.',
  ],
  [
    'Can other people follow a request?',
    'Yes. Under “Following” on the request, type their name and pick them from the Yondr directory. They see it and get updates in their bell.',
  ],
  [
    'Which emails will I get?',
    'By default, only emails that need you. When you’re asked to act (approve a request, answer a question put to you, review work delivered to you, make the changes asked for, check or upload a media release), you get an email right away, and a reminder after 2 and 5 working days if it’s still waiting; these can’t be switched off, because work would stall, but you can get them together twice a day (9 am and 2 pm Eastern) instead. When someone @mentions you, you get an email after 10 minutes (three or more come as one email); or choose an hourly, daily or weekly roundup, or none. Everything else, like status changes and new comments, is in the bell in the top bar; you can also get a daily or weekly roundup of it. Never about something you did yourself. Choose on Your profile (click your picture at the foot of the sidebar) → Email settings, or use the link at the bottom of any email.',
  ],
  [
    'How do I mention someone?',
    'In a comment, type @ and their name (for example “@Dana Designer”), or pick them from “@ Mention someone…” under the message box. You can mention anyone who can see the request; in an internal note, anyone on the marketing team. They get an email with your message and a link to reply.',
  ],
  ['Who can see my request?', 'You, your approver, anyone following it, and the marketing team. Nobody else at Yondr sees it.'],
  ['How do I cancel?', 'Open the request and choose Cancel request, with a short reason. You can duplicate it later if it comes back.'],
];

export default async function help(main) {
  setTitle('Help');
  const settings = await loadSettings().catch(() => ({}));
  const byCat = CATEGORIES.map((c) => ({ c, types: TYPES.filter((t) => t.category === c.id && settings[t.id]?.enabled !== false) })).filter(
    (g) => g.types.length,
  );

  main.innerHTML = String(
    html`<div class="page narrow prose">
      <p class="eyebrow">Help</p>
      <h1>How marketing requests work</h1>
      <p class="lede muted" style="margin-top:10px">
        One place to ask marketing for anything, from a line of copy to a full trade show kit, and to see exactly where it is.
      </p>
      <ol class="flow-steps">
        <li><b>Brief</b>Choose what you need and answer the questions for it. Attach examples.</li>
        <li><b>Approve</b>Your manager (or your vertical’s approver) approves, declines or asks a question.</li>
        <li><b>Queue</b>Marketing routes it to the right person, who is alerted straight away.</li>
        <li><b>Produce</b>Questions and drafts happen in the request, visible to everyone involved.</li>
        <li><b>Review</b>You accept the work or ask for changes, then rate it.</li>
      </ol>

      <h2>Statuses</h2>
      <dl class="kv">
        ${Object.entries(STATUSES).map(
          ([k, s]) =>
            html`<dt><span class="badge t-${s.tone}">${s.label}</span></dt>
              <dd>${DESCRIBE[k]}</dd>`,
        )}
      </dl>

      <h2>Who does what</h2>
      <ul>
        <li><strong>Everyone at Yondr</strong> can request work, follow requests, answer questions and review deliverables.</li>
        <li>
          <strong>Approvers</strong> (usually managers, marked as approvers by a marketing lead) approve or decline requests from their
          team, or ask questions first.
        </li>
        <li>
          <strong>Marketing team</strong> members pick up unassigned work, ask questions, keep internal notes and deliver the work assigned
          to them.
        </li>
        <li><strong>Marketing leads</strong> also assign work, set who receives each type of request, and see every report.</li>
        <li><strong>Admins</strong> manage people and roles.</li>
      </ul>
      ${store.me && store.me.role === 'requester' ? '' : html`<p class="small muted">You can manage people and routing under <a href="/admin" data-link>People &amp; routing</a> if you’re a lead or admin.</p>`}

      <h2>How timing works</h2>
      <p>
        Tell us the date you need the work by, and set a priority. There is no fixed turnaround per request type: the person who picks up
        your request estimates when it will be ready, based on the brief and what else the team is working on. You see the estimate on the
        request, with a flag if it’s later than your date, and you’re notified whenever it changes.
      </p>
      <h2>What you can ask for</h2>
      ${byCat.map(
        (g) =>
          html`<h3>${g.c.name}</h3>
            <dl class="kv">
              ${g.types.map(
                (t) =>
                  html`<dt>${t.name}</dt>
                    <dd>${t.summary}${(settings[t.id]?.requiresApproval ?? t.requiresApproval) ? '' : ' No approval needed.'}</dd>`,
              )}
            </dl>`,
      )}

      <h2>Questions</h2>
      ${FAQ.map(
        ([q, a]) =>
          html`<details class="faq">
            <summary>${q}</summary>
            <p>${a}</p>
          </details>`,
      )}

      <h2>Still stuck?</h2>
      <p>
        Start a request with <a href="/new/other" data-link>Something else</a> and describe what you need, or ask in a comment on any
        request. ${icon('message', 16)}
      </p>
      <p>
        Something wrong with the portal itself, or an idea to make it better? Use the <strong>Give feedback</strong> tab at the edge of the
        screen. Pick what kind of feedback it is and which part of the portal it's about, and add a screenshot if it helps. It goes to the
        team that builds the portal, and you can follow replies under <em>My feedback</em>. Please don't put client details in bug reports.
      </p>
    </div>`,
  );
}

const DESCRIBE = {
  draft: 'You’re still writing it. Only you can see it.',
  pending_approval: 'Sent to your approver.',
  needs_info: 'Someone asked you a question and work is paused until you answer.',
  rejected: 'Not approved yet. Revise and resubmit, or cancel it.',
  approved: 'Approved and in the marketing queue, waiting to start.',
  in_progress: 'Marketing is working on it.',
  in_review: 'Work is ready. Accept it or ask for changes.',
  on_hold: 'Paused by marketing, with a reason.',
  completed: 'Delivered and closed.',
  cancelled: 'Cancelled, with a reason.',
};
