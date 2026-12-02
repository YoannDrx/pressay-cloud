import { z } from 'zod';

const emailList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  )
  .pipe(z.array(z.email()));

const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    VERCEL: z.literal('1').optional(),
    VERCEL_PROJECT_ID: z.string().startsWith('prj_').optional(),
    PRESSAY_DEPLOYMENT_ENV: z
      .enum(['development', 'staging', 'production'])
      .default('development'),
    DATABASE_URL: z.url().startsWith('postgresql://'),
    DATABASE_URL_UNPOOLED: z.url().startsWith('postgresql://').optional(),
    PRESSAY_ALLOWED_ORIGINS: z.string().default('http://localhost:1420'),
    PRESSAY_API_URL: z.url().default('http://localhost:3000'),
    PRESSAY_BETTER_AUTH_JWT_ISSUER: z.url().optional(),
    PRESSAY_BETTER_AUTH_JWT_AUDIENCE: z
      .string()
      .min(1)
      .default('https://api.press-say.app'),
    PRESSAY_BETTER_AUTH_JWKS_URL: z.url().optional(),
    // Dedicated audience for the web server-side proxy (step-up capable tokens).
    PRESSAY_WEB_PROXY_JWT_AUDIENCE: z.string().min(1).default('pressay-web-proxy'),
    // Rollout switch: accept proxy tokens minted with the API audience until the
    // web app emits the dedicated proxy audience, then set to false.
    PRESSAY_WEB_PROXY_LEGACY_AUDIENCE_ALLOWED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    // Public OAuth client of the macOS app at the web issuer (advertised only).
    PRESSAY_DESKTOP_OAUTH_CLIENT_ID: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .default('w9ckUgrcFp7H7wNV'),
    PRESSAY_INTERNAL_JWT_ISSUER: z.url().default('https://press-say.app/internal'),
    PRESSAY_INTERNAL_JWT_SECRET: z.string().min(32).optional(),
    // Cloud -> web internal calls (identity deletion) are signed with the same
    // shared secret under this distinct issuer and the pressay-web-internal audience.
    PRESSAY_CLOUD_INTERNAL_JWT_ISSUER: z
      .url()
      .default('https://api.press-say.app/internal'),
    // Defaults to the origin of PRESSAY_BETTER_AUTH_JWT_ISSUER.
    PRESSAY_WEB_INTERNAL_ORIGIN: z.url().optional(),
    DEVICE_IDENTIFIER_HMAC_SECRET: z.string().min(32).optional(),
    RATE_LIMIT_HMAC_SECRET: z.string().min(32).optional(),
    PRESSAY_REFERRALS_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    RESEND_API_KEY: z.string().min(1).optional(),
    PRESSAY_EMAIL_FROM: z.email().optional(),
    PRESSAY_EMAIL_WEB_ORIGIN: z.url().startsWith('https://').optional(),
    PRESSAY_CAMPAIGN_SECRET: z.string().min(32).optional(),
    CRON_SECRET: z.string().min(32).optional(),
    // Optional: the daily operations digest is also posted here as JSON.
    OPS_ALERT_WEBHOOK_URL: z.url().startsWith('https://').optional(),
    PRESSAY_CLOUD_PROCESSING_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    PRESSAY_CLOUD_ACCOUNT_RATE_PER_MINUTE: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(60),
    PRESSAY_CLOUD_DEVICE_RATE_PER_MINUTE: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(30),
    PRESSAY_CLOUD_IP_RATE_PER_MINUTE: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(120),
    ENTITLEMENT_SIGNING_PRIVATE_KEY: z.string().min(1).optional(),
    ENTITLEMENT_SIGNING_KEY_ID: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,80}$/)
      .default('pressay-entitlement-development'),
    APPLE_APP_BUNDLE_IDENTIFIER: z.string().min(1).optional(),
    // Verified emails allowed to claim the operations owner seat (comma-separated).
    PRESSAY_OPERATIONS_OWNER_EMAILS: emailList,
    PRESSAY_QA_EMAILS: emailList,
    STRIPE_TEST_CHECKOUT_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    // Retention of operational records (see docs/ARCHITECTURE.md).
    PRESSAY_RETENTION_IDEMPOTENCY_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(30),
    PRESSAY_RETENTION_USAGE_RESERVATION_DAYS: z.coerce
      .number()
      .int()
      .min(31)
      .max(3650)
      .default(395),
    PRESSAY_RETENTION_PROVIDER_EVENT_DAYS: z.coerce
      .number()
      .int()
      .min(90)
      .max(3650)
      .default(400),
    // Audit ledger: personal-data reads and exports are kept this long...
    PRESSAY_RETENTION_AUDIT_READ_DAYS: z.coerce
      .number()
      .int()
      .min(30)
      .max(3650)
      .default(365),
    // ...and administrative actions (grants, devices, deletions, roles) this long.
    PRESSAY_RETENTION_AUDIT_ACTION_DAYS: z.coerce
      .number()
      .int()
      .min(365)
      .max(3650)
      .default(1825),
    // App Review and TestFlight purchase in the Apple Sandbox against the
    // production API, so production keeps verifying Sandbox payloads. In
    // production a Sandbox purchase grants Pro only to the Pressay account IDs
    // in APPLE_SANDBOX_ALLOWED_ACCOUNT_IDS (empty list: no account), for at
    // most APPLE_SANDBOX_MAX_GRANT_HOURS, and never unlocks paid Cloud services.
    APPLE_SANDBOX_IN_PRODUCTION_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((value) => value === 'true'),
    APPLE_SANDBOX_ALLOWED_ACCOUNT_IDS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.uuid())),
    APPLE_SANDBOX_MAX_GRANT_HOURS: z.coerce.number().int().min(1).max(720).default(24),
    APP_STORE_ISSUER_ID: z.uuid().optional(),
    APP_STORE_KEY_ID: z.string().min(1).max(64).optional(),
    APP_STORE_PRIVATE_KEY_BASE64: z.string().min(1).optional(),
    APP_STORE_APP_APPLE_ID: z.coerce.number().int().positive().optional(),
    APP_STORE_PRODUCT_PRO_MONTHLY: z.string().min(1).max(255).optional(),
    APP_STORE_PRODUCT_PRO_ANNUAL: z.string().min(1).max(255).optional(),
    OPENAI_API_KEY: z.string().startsWith('sk-').optional(),
    OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
    OPENAI_TRANSFORM_MODEL: z.string().default('gpt-5-mini-2025-08-07'),
    OPENAI_TRANSCRIPTION_MODEL: z.string().default('gpt-4o-mini-transcribe-2025-12-15'),
    OPENAI_TRANSFORM_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .default(45_000),
    OPENAI_TRANSCRIPTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(180_000)
      .default(120_000),
    STRIPE_SECRET_KEY: z
      .string()
      .regex(/^(sk|rk)_(test|live)_/)
      .optional(),
    STRIPE_EXPECTED_ACCOUNT_ID: z
      .string()
      .regex(/^acct_[A-Za-z0-9]+$/)
      .optional(),
    STRIPE_COMMERCIAL_LAUNCH_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    PRESSAY_PRO_CURRENCY: z
      .string()
      .regex(/^[a-z]{3}$/)
      .default('eur'),
    PRESSAY_PRO_MONTHLY_AMOUNT_MINOR: z.coerce.number().int().positive().default(799),
    PRESSAY_PRO_ANNUAL_AMOUNT_MINOR: z.coerce.number().int().positive().default(6900),
    // App Store catalogue price, used for metrics when a signed transaction
    // carries no price. Defaults to the Stripe catalogue amounts above.
    PRESSAY_APP_STORE_MONTHLY_AMOUNT_MINOR: z.coerce
      .number()
      .int()
      .positive()
      .optional(),
    PRESSAY_APP_STORE_ANNUAL_AMOUNT_MINOR: z.coerce
      .number()
      .int()
      .positive()
      .optional(),
    // Stripe Tax in Checkout. Keep false until Stripe Tax is activated, the
    // tax registrations exist and the prices are tax-inclusive.
    STRIPE_AUTOMATIC_TAX_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    STRIPE_TAX_ID_COLLECTION_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    // Stripe product tax code applied by billing:provision when tax is enabled.
    STRIPE_PRODUCT_TAX_CODE: z
      .string()
      .regex(/^txcd_\d{8}$/)
      .default('txcd_10103000'),
    // Pro stays available this many days after a renewal payment fails.
    STRIPE_PAST_DUE_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(7),
    STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
    STRIPE_PRODUCT_PRO: z.string().startsWith('prod_').optional(),
    STRIPE_PRICE_PRO_MONTHLY: z.string().startsWith('price_').optional(),
    STRIPE_PRICE_PRO_ANNUAL: z.string().startsWith('price_').optional(),
    STRIPE_CHECKOUT_SUCCESS_URL: z
      .url()
      .default('https://press-say.app/account?checkout=success'),
    STRIPE_CHECKOUT_CANCEL_URL: z
      .url()
      .default('https://press-say.app/checkout/cancel'),
    STRIPE_PORTAL_RETURN_URL: z.url().default('https://press-say.app/account'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  })
  .superRefine((environment, context) => {
    if (
      Boolean(environment.PRESSAY_BETTER_AUTH_JWT_ISSUER) !==
      Boolean(environment.PRESSAY_BETTER_AUTH_JWKS_URL)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['PRESSAY_BETTER_AUTH_JWKS_URL'],
        message: 'Better Auth issuer and JWKS URL must be configured together',
      });
    }

    // The desktop app pins one entitlement key per environment. Signing
    // production snapshots with the staging key makes every Mac show Free, and
    // the reverse would let staging tokens unlock production builds.
    const productionKeyId = environment.ENTITLEMENT_SIGNING_KEY_ID.startsWith(
      'pressay-entitlement-production-',
    );
    if (environment.PRESSAY_DEPLOYMENT_ENV === 'production' && !productionKeyId) {
      context.addIssue({
        code: 'custom',
        path: ['ENTITLEMENT_SIGNING_KEY_ID'],
        message:
          'production must sign entitlements with a pressay-entitlement-production-* key',
      });
    }
    if (environment.PRESSAY_DEPLOYMENT_ENV !== 'production' && productionKeyId) {
      context.addIssue({
        code: 'custom',
        path: ['ENTITLEMENT_SIGNING_KEY_ID'],
        message: 'only production may sign with a production entitlement key',
      });
    }

    const canonicalVercelProjectIds = {
      staging: 'prj_QKq9S0LqVbPQD6qvFZDiVNldSzLE',
      production: 'prj_wjK1Ur48HVNXiNwgoPJKilFoCHem',
    } as const;
    if (
      environment.VERCEL === '1' &&
      environment.PRESSAY_DEPLOYMENT_ENV !== 'development'
    ) {
      const expectedProjectId =
        canonicalVercelProjectIds[environment.PRESSAY_DEPLOYMENT_ENV];
      if (environment.VERCEL_PROJECT_ID !== expectedProjectId) {
        context.addIssue({
          code: 'custom',
          path: ['VERCEL_PROJECT_ID'],
          message: `${environment.PRESSAY_DEPLOYMENT_ENV} is bound to its canonical Vercel project`,
        });
      }
    }

    const stripeKey = environment.STRIPE_SECRET_KEY;
    if (stripeKey) {
      const canonicalKeyPrefix =
        environment.PRESSAY_DEPLOYMENT_ENV === 'staging'
          ? 'rk_test_'
          : environment.PRESSAY_DEPLOYMENT_ENV === 'production'
            ? 'rk_live_'
            : undefined;

      if (canonicalKeyPrefix && !stripeKey.startsWith(canonicalKeyPrefix)) {
        context.addIssue({
          code: 'custom',
          path: ['STRIPE_SECRET_KEY'],
          message: `${environment.PRESSAY_DEPLOYMENT_ENV} must use a restricted ${canonicalKeyPrefix.includes('_test_') ? 'test' : 'live'} Stripe key`,
        });
      }

      if (
        environment.PRESSAY_DEPLOYMENT_ENV === 'development' &&
        stripeKey.includes('_live_')
      ) {
        context.addIssue({
          code: 'custom',
          path: ['STRIPE_SECRET_KEY'],
          message: 'development must not use a live Stripe key',
        });
      }
    }

    if (environment.STRIPE_COMMERCIAL_LAUNCH_ENABLED) {
      if (environment.PRESSAY_DEPLOYMENT_ENV !== 'production') {
        context.addIssue({
          code: 'custom',
          path: ['STRIPE_COMMERCIAL_LAUNCH_ENABLED'],
          message: 'commercial Stripe launch is allowed only in production',
        });
      }
    }
    if (
      environment.STRIPE_TEST_CHECKOUT_ENABLED &&
      (environment.PRESSAY_DEPLOYMENT_ENV !== 'staging' ||
        environment.VERCEL !== '1' ||
        !environment.PRESSAY_QA_EMAILS.length ||
        [
          environment.STRIPE_CHECKOUT_SUCCESS_URL,
          environment.STRIPE_CHECKOUT_CANCEL_URL,
          environment.STRIPE_PORTAL_RETURN_URL,
        ].some((url) => new URL(url).origin !== 'https://staging.press-say.app'))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['STRIPE_TEST_CHECKOUT_ENABLED'],
        message:
          'Test checkout requires the staging deployment, staging return URLs and an email allowlist',
      });
    }
    if (
      environment.STRIPE_COMMERCIAL_LAUNCH_ENABLED ||
      environment.STRIPE_TEST_CHECKOUT_ENABLED
    ) {
      for (const [name, value] of [
        ['STRIPE_SECRET_KEY', environment.STRIPE_SECRET_KEY],
        ['STRIPE_EXPECTED_ACCOUNT_ID', environment.STRIPE_EXPECTED_ACCOUNT_ID],
        ['STRIPE_WEBHOOK_SECRET', environment.STRIPE_WEBHOOK_SECRET],
        ['STRIPE_PRODUCT_PRO', environment.STRIPE_PRODUCT_PRO],
        ['STRIPE_PRICE_PRO_MONTHLY', environment.STRIPE_PRICE_PRO_MONTHLY],
        ['STRIPE_PRICE_PRO_ANNUAL', environment.STRIPE_PRICE_PRO_ANNUAL],
      ] as const) {
        if (!value) {
          context.addIssue({
            code: 'custom',
            path: [name],
            message: `${name} is required when Stripe checkout is enabled`,
          });
        }
      }
    }
  });

export type Environment = z.infer<typeof environmentSchema> & {
  allowedOrigins: readonly string[];
};

let cachedEnvironment: Environment | undefined;

/**
 * Normalize a comma-separated origin list to exact browser origins
 * (scheme + host + port, lowercase, no trailing slash or path). Throws on an
 * entry that is not a URL so a typo fails configuration instead of CORS.
 */
export function parseAllowedOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => new URL(origin).origin);
}

export function getEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  if (source === process.env && cachedEnvironment) return cachedEnvironment;

  const parsed = environmentSchema.parse(source);
  const allowedOrigins = parseAllowedOrigins(parsed.PRESSAY_ALLOWED_ORIGINS);

  if (allowedOrigins.length === 0) {
    throw new Error('PRESSAY_ALLOWED_ORIGINS must contain at least one origin');
  }

  const environment = Object.freeze({ ...parsed, allowedOrigins });
  if (source === process.env) cachedEnvironment = environment;
  return environment;
}

/**
 * Stripe mode a deployment operates in: live objects in production, test
 * objects everywhere else. The parser above pins the Stripe key prefix to the
 * same rule, so objects and events from the other mode never belong here.
 */
export function expectedStripeLivemode(
  environment: Pick<Environment, 'PRESSAY_DEPLOYMENT_ENV'>,
): boolean {
  return environment.PRESSAY_DEPLOYMENT_ENV === 'production';
}

export function clearEnvironmentCacheForTests(): void {
  cachedEnvironment = undefined;
}

export function requireEnvironmentValue(
  value: string | undefined,
  name: string,
): string {
  if (!value) throw new Error(`${name} is required`);
  return value;
}
