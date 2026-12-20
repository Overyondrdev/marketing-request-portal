// Secrets and local-only settings (not in wrangler.jsonc, so `wrangler types` doesn't know them).
interface Env {
  /** Comma-separated emails that are always admins. `wrangler secret put OWNER_EMAILS`. */
  OWNER_EMAILS?: string;
  /** Resend API key (sending access) for notification email. `wrangler secret put RESEND_API_KEY`. */
  RESEND_API_KEY?: string;
  /** Optional: the key that signs one-click unsubscribe links (src/lib/unsubscribe.ts). Without it, RESEND_API_KEY is used. `wrangler secret put UNSUBSCRIBE_SECRET`. */
  UNSUBSCRIBE_SECRET?: string;
  /** Optional Slack incoming-webhook URL for the marketing channel. `wrangler secret put SLACK_WEBHOOK_URL`. */
  SLACK_WEBHOOK_URL?: string;
  /** Optional: lets Yondr Ops call GET /api/ops/health (same value as REQUESTS_OPS_HEALTH_TOKEN there). `wrangler secret put OPS_HEALTH_TOKEN`. */
  OPS_HEALTH_TOKEN?: string;
  /** Local development only (.dev.vars): sign in as this email without Access. */
  DEV_EMAIL?: string;
  // STAGING and STAGING_TEST_JWK (staging env vars) are in worker-configuration.d.ts.
  /** Staging twin only: the private key that signs test sessions. `wrangler secret put STAGING_TEST_PRIVATE_JWK --env staging`. */
  STAGING_TEST_PRIVATE_JWK?: string;
}
