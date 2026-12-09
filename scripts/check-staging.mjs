#!/usr/bin/env node
// Guard rails for the staging twin (run by `npm run check` and CI). Fails if:
//   - the PRODUCTION config (top level of wrangler.jsonc) has STAGING, STAGING_TEST_JWK or STAGING_TEST_PRIVATE_JWK
//     (they turn on the test sign-in, so production must never have them), or
//   - the staging environment could touch production: same Worker name, host, database or bucket, email turned on,
//     or workers_dev / preview_urls not false, or
//   - the owner's staging role bar could reach production (public/ mentions it, or the staging guards are missing).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseJsonc, roleBarProblems, stagingProblems } from './staging-rules.mjs';

/** Every text file under public/ (the app bundled into the production Worker too). */
function publicFiles(dir = 'public', out = {}) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) publicFiles(p, out);
    else if (/\.(html|js|css|json|svg|txt)$/.test(name)) out[p] = readFileSync(p, 'utf8');
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = [
    ...stagingProblems(parseJsonc(readFileSync(process.argv[2] || 'wrangler.jsonc', 'utf8'))),
    ...roleBarProblems({
      publicFiles: publicFiles(),
      indexTs: readFileSync('src/index.ts', 'utf8'),
      stagingTs: readFileSync('src/lib/staging.ts', 'utf8'),
    }),
  ];
  if (problems.length) {
    console.error(problems.map((x) => '✗ ' + x).join('\n'));
    process.exit(1);
  }
  console.log('check-staging: production has no staging settings; staging is separate from production; the role bar stays on staging');
}
