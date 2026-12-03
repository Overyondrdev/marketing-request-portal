// Before every run: empty staging and recreate the test people (POST /__staging/reset), so runs are repeatable.
import { api, KEY } from './helpers.mjs';

export default async function globalSetup() {
  const ctx = await api();
  const res = await ctx.post('/__staging/reset', { headers: { 'x-staging-key': KEY } });
  if (!res.ok()) throw new Error(`staging reset failed: ${res.status()} ${await res.text()}`);
  console.log('staging reset:', await res.text());
  await ctx.dispose();
}
