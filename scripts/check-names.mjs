// Repository check: one name, one meaning (run by npm run check). Exits non-zero with a list.
const problems = [];
// One name, one meaning (25 Dec 2026, platform-wide after two real bugs: a reused CSS class laid the Asset Library's
// comments out side by side, and a second `function approveDialog` in Ops replaced the first so "Approve more spend"
// opened the wrong dialog). (a) A bare CSS class may not get two different `display` values in one stylesheet and
// @media context (scripts/css-conflicts.mjs). (b) A browser script may not declare the same top-level function twice
// (the later one silently replaces the earlier).
{
  const { layoutConflicts } = await import('./css-conflicts.mjs');
  const { readdirSync: rd, readFileSync: rf, statSync: st } = await import('node:fs');
  const { join: jn } = await import('node:path');
  const files = (d) => {
    const out = [];
    let names = [];
    try {
      names = rd(d);
    } catch {
      return out;
    }
    for (const n of names) {
      if (/node_modules|squarespace|vendor|generated/.test(n)) continue;
      const p = jn(d, n);
      if (st(p).isDirectory()) out.push(...files(p));
      else out.push(p);
    }
    return out;
  };
  for (const f of files('public')) {
    if (f.endsWith('.css'))
      for (const c of layoutConflicts(rf(f, 'utf8')))
        problems.push(
          `${f}:${c.second.line}: ${c.cls} is already "display: ${c.first.display}" at line ${c.first.line}${c.ctx ? ` (${c.ctx})` : ''}; this makes it "${c.second.display}" everywhere. Give the new component its own class, or scope the rule.`,
        );
    if (/\.m?js$/.test(f)) {
      const seen = new Map();
      rf(f, 'utf8')
        .split('\n')
        .forEach((line, n) => {
          const m = /^( {2})function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line);
          if (!m) return;
          if (seen.has(m[2]))
            problems.push(
              `${f}:${n + 1}: function ${m[2]} is already declared at line ${seen.get(m[2])}; the later one silently replaces it. Rename one.`,
            );
          else seen.set(m[2], n + 1);
        });
    }
  }
}

if (problems.length) {
  console.error(problems.map((p) => '✗ ' + p).join('\n'));
  process.exit(1);
}
console.log('check-names: one class, one layout; one function name');
