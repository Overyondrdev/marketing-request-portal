import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { fakeAssetLibrary } from './test/fake-asset-library.ts';
import { fakeTasks } from './test/fake-tasks.ts';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      // No Cloudflare account in tests or CI: the Workers AI binding stays local (calls fail, and the "Describe it"
      // suggestions fall back to the no-AI path, which test/assist.test.ts covers; it stubs env.AI for the AI path).
      remoteBindings: false,
      miniflare: {
        // The Asset Library over its service binding: a stand-in (test/fake-asset-library.ts) with fictional assets.
        // Yondr Tasks' RequestsLink entrypoint: a stand-in too (test/fake-tasks.ts).
        serviceBindings: { ASSET_LIBRARY: fakeAssetLibrary, TASKS: fakeTasks },
        // Test-only: migrations to apply, and a local identity (the Access check is tested separately).
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(__dirname, 'migrations')),
          DEV_EMAIL: 'sam.requester@overyondr.com',
          OWNER_EMAILS: 'alex.owner@overyondr.com',
          // Email on, with a fake key: test/api.test.ts intercepts the calls to Resend.
          EMAIL_ENABLED: 'on',
          RESEND_API_KEY: 're_test_key',
        },
      },
    })),
  ],
  // e2e/ is Playwright against staging (npm run e2e:staging), not Vitest.
  test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/apply-migrations.ts'] },
});
