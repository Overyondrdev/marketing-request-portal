// Seniority rows for the org charts (Who's who; owner, 2 Jan 2027: "put people on the same horizontal lines as their
// titles outline. For example, just because a manager reports to an SVP it doesn't mean they are on line to a VP that
// reports to an SVP. Managers and directors are still under VPs and SVPs."). From the job title alone; the chart also
// keeps everyone at least one row below their own manager.

export const RANKS = ['C-suite', 'SVP / EVP', 'VP', 'Director', 'Manager', 'Team'];
/** The row a title belongs on (0 C-suite … 5 Team). Pure. */
export function rankOf(title) {
  const t = ` ${String(title || '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')} `;
  // Vice presidents first, so "President" in "Senior Vice President" doesn't read as the President.
  if (/ (evp|svp|executive vice president|senior vice president|executive advisor) /.test(t)) return 1;
  if (/ (vp|vice president) /.test(t)) return 2;
  if (/ (ceo|coo|cfo|cto|president|chief) /.test(t)) return 0;
  if (/ (director|head of) /.test(t)) return 3;
  if (/ (manager|lead) /.test(t)) return 4;
  return 5;
}
