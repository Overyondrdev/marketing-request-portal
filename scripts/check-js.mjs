#!/usr/bin/env node
// Syntax-check every browser module in public/js (they ship unbundled, so a typo breaks the app). Also: no licensed
// 205TF font file anywhere in the repository, and the shared brand type files are unchanged copies.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const files = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.js')) files.push(p);
  }
})('public/js');
let failed = 0;
for (const f of files) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    failed++;
    console.error(String(e.stderr || e.message));
  }
}
console.log(`${files.length - failed}/${files.length} browser modules OK`);

// The licensed brand fonts (Exposure, Milling; 205TF) are served from R2 by src/lib/yondr-fonts.js, never kept here
// (this repository is public; handbook 13 "Brand type"). Both shared copies must be unchanged copies of
// overyondr-website-v1 scripts/shared (CI also compares them byte for byte).
const SKIP = new Set(['node_modules', '.git', '.wrangler', 'dist', 'test-results', 'playwright-report']);
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    if (SKIP.has(f)) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (/(milling|205tf|exposure)[^/]*\.(otf|ttf|woff2?|eot)$/i.test(p)) {
      failed++;
      console.error(`${p}: licensed 205TF font files must never be in the repository (they are served from R2)`);
    }
  }
})('.');
for (const [f, src] of [
  ['src/lib/yondr-fonts.js', 'fonts.js'],
  ['public/css/yondr-type.css', 'yondr-type.css'],
  ['public/css/yondr-ui.css', 'yondr-ui.css'],
  ['public/js/lib/yondr-shell.js', 'yondr-shell.js'],
  ['public/js/lib/yondr-avatar.js', 'yondr-avatar.js'],
  ['public/js/lib/yondr-icons.js', 'yondr-icons.js'],
  ['public/css/yondr-icons.css', 'yondr-icons.css'],
  ['public/js/lib/yondr-tour.js', 'yondr-tour.js'],
  ['public/css/yondr-tour.css', 'yondr-tour.css'],
]) {
  if (!readFileSync(f, 'utf8').includes(`Source of truth: overyondr-website-v1/scripts/shared/${src}`)) {
    failed++;
    console.error(`${f}: must be an unchanged copy of overyondr-website-v1/scripts/shared/${src}`);
  }
}
process.exit(failed ? 1 : 0);
