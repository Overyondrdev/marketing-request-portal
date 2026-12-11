// The staging guard rails as pure functions (no Node imports), shared by scripts/check-staging.mjs and the tests.
export const STAGING_ONLY = ['STAGING', 'STAGING_TEST_JWK', 'STAGING_TEST_PRIVATE_JWK'];
// The licensed brand fonts (read only, shared by every signed-in tool; src/lib/yondr-fonts.js).
export const SHARED_FONTS = { binding: 'YONDR_FONTS', bucket_name: 'yondr-v1-licensed-fonts' };

/** Parse JSON with comments and trailing commas (wrangler.jsonc). */
export function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** Problems with a parsed wrangler config: string[] (empty = fine). */
export function stagingProblems(cfg) {
  const p = [];
  const vars = cfg.vars || {};
  for (const k of STAGING_ONLY) if (k in vars) p.push(`production vars must not contain ${k} (it turns on the staging test sign-in)`);
  const st = cfg.env?.staging;
  if (!st) return [...p, 'env.staging is missing'];
  const sv = st.vars || {};
  if (sv.STAGING !== '1') p.push('env.staging.vars.STAGING must be "1"');
  if (!sv.STAGING_TEST_JWK) p.push('env.staging.vars.STAGING_TEST_JWK (public key) is missing');
  else if (/"d"\s*:/.test(sv.STAGING_TEST_JWK)) p.push('env.staging.vars.STAGING_TEST_JWK must be the PUBLIC key (it has "d")');
  else if (sv.YONDR_AUTH_PUBLIC_JWK && JSON.parse(sv.STAGING_TEST_JWK).kid === JSON.parse(sv.YONDR_AUTH_PUBLIC_JWK).kid)
    p.push('the staging test key must have its own kid');
  if (sv.EMAIL_ENABLED === 'on') p.push('env.staging must not send email (EMAIL_ENABLED "off"; the Outbox keeps it)');
  if (st.workers_dev !== false || st.preview_urls !== false) p.push('env.staging needs workers_dev: false and preview_urls: false');
  if (st.name && st.name === cfg.name) p.push('env.staging must not use the production Worker name');
  const hosts = (r) => (r || []).map((x) => (typeof x === 'string' ? x : x.pattern));
  if (!hosts(st.routes).length) p.push('env.staging needs its own route');
  for (const h of hosts(st.routes)) if (hosts(cfg.routes).includes(h)) p.push(`env.staging must not use the production host ${h}`);
  const dbs = (c) => (c.d1_databases || []).flatMap((d) => [d.database_name, d.database_id]);
  for (const d of dbs(st)) if (dbs(cfg).includes(d)) p.push(`env.staging must not use the production database ${d}`);
  // The brand fonts bucket is the one bucket both may bind: fonts only, read only, as YONDR_FONTS (handbook 13 "Brand type").
  const shared = (b) => b.binding === SHARED_FONTS.binding && b.bucket_name === SHARED_FONTS.bucket_name;
  const buckets = (c) => (c.r2_buckets || []).filter((b) => !shared(b)).map((b) => b.bucket_name);
  for (const b of buckets(st)) if (buckets(cfg).includes(b)) p.push(`env.staging must not use the production bucket ${b}`);
  for (const b of [...(cfg.r2_buckets || []), ...(st.r2_buckets || [])]) {
    if (b.bucket_name === SHARED_FONTS.bucket_name && !shared(b))
      p.push(`${SHARED_FONTS.bucket_name} may only be bound as ${SHARED_FONTS.binding}`);
  }
  return p;
}
