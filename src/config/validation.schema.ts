import * as Joi from 'joi';
import { DEFAULT_OTP_TEMPLATE } from './configuration';

export const configValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  DATABASE_URL: Joi.string().required(),
  REDIS_URL: Joi.string().required(),
  JWT_ACCESS_SECRET: Joi.string().required(),
  JWT_ACCESS_TTL: Joi.string().default('15m'),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_REFRESH_TTL: Joi.string().default('30d'),
  OTP_TTL_SECONDS: Joi.number().default(120),
  OTP_LENGTH: Joi.number().default(5),
  OTP_MAX_ATTEMPTS: Joi.number().default(6),
  SMS_PROVIDER: Joi.string().valid('kavenegar', 'mock').default('mock'),
  KAVENEGAR_API_KEY: Joi.string().when('SMS_PROVIDER', {
    is: 'kavenegar',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  // Optional even when SMS_PROVIDER=kavenegar: `sender` is documented as an
  // optional parameter of sms/send, and Kavenegar falls back to the account's
  // default line when it is omitted. The OTP path never consults it at all —
  // verify/lookup sends on the line bound to the template itself.
  KAVENEGAR_SENDER: Joi.string().optional().allow(''),
  // Kavenegar's Verify/Lookup API renders the OTP SMS from a template
  // registered on the account, not from client-provided text — this names that
  // template. Defaulted (not required); create the panel template under that
  // default name, or set this to match whatever you named it. See
  // docs/runbook.md §6.1 for the template body to register.
  KAVENEGAR_OTP_TEMPLATE: Joi.string().empty('').default(DEFAULT_OTP_TEMPLATE),
  PAYMENT_PROVIDER: Joi.string()
    .valid('zarinpal', 'vandar', 'mock')
    .default('mock'),
  ZARINPAL_MERCHANT_ID: Joi.string().when('PAYMENT_PROVIDER', {
    is: 'zarinpal',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  ZARINPAL_SANDBOX: Joi.string().valid('true', 'false').default('false'),
  ZARINPAL_CALLBACK_BASE_URL: Joi.string().when('PAYMENT_PROVIDER', {
    is: 'zarinpal',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
  // Vandar: escrow business-wallet gateway (docs/final-product.md §10) — the
  // primary MVP payment target. Exact field names are provisional pending
  // Vandar's own API docs; VandarPaymentProvider is currently mock-backed
  // (docs/roadmap-v1-core.md §1.4) until real credentials are provisioned,
  // so these two stay optional even when PAYMENT_PROVIDER=vandar rather than
  // required — tightening this is part of wiring up the real integration.
  // The IPG gateway key and the business name are both REQUIRED under
  // PAYMENT_PROVIDER=vandar. Making them optional is how you get a service
  // that boots happily and then fails on the first real payment.
  VANDAR_API_KEY: Joi.string().when('PAYMENT_PROVIDER', {
    is: 'vandar',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  VANDAR_BUSINESS_NAME: Joi.string().when('PAYMENT_PROVIDER', {
    is: 'vandar',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  VANDAR_BASE_URL: Joi.string().uri().default('https://api.vandar.io'),
  VANDAR_IPG_BASE_URL: Joi.string().uri().default('https://ipg.vandar.io'),
  // Vandar's docs claim 1,000; the gateway actually rejects below 16,200.
  VANDAR_IPG_MIN_AMOUNT_RIAL: Joi.number().min(0).default(16200),
  // Every 6 hours. Frequent relative to the 5-day access-token life on
  // purpose: the cost of an unnecessary check is one cheap DB read, while
  // the cost of missing the window is a manual dashboard reissue.
  VANDAR_TOKEN_REFRESH_CRON: Joi.string().default('0 */6 * * *'),
  // Bootstrap only — VandarTokenService owns the rotating pair once seeded,
  // since a token refreshed at runtime cannot be written back to .env.
  // Required whenever a Bearer-authenticated product is switched on.
  VANDAR_ACCESS_TOKEN: Joi.string().when('VANDAR_SETTLEMENT_ENABLED', {
    is: 'true',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  VANDAR_REFRESH_TOKEN: Joi.string().when('VANDAR_SETTLEMENT_ENABLED', {
    is: 'true',
    then: Joi.required(),
    otherwise: Joi.optional().allow(''),
  }),
  VANDAR_SETTLEMENT_ENABLED: Joi.string()
    .valid('true', 'false')
    .default('false'),
  VANDAR_REFUND_ENABLED: Joi.string().valid('true', 'false').default('false'),
  VANDAR_INSTANT_SETTLEMENT_ENABLED: Joi.string()
    .valid('true', 'false')
    .default('false'),
  CURRENCY_UNIT: Joi.string().valid('IRR', 'TMN').default('IRR'),
  HOLD_TTL_SECONDS: Joi.number().default(600),
  // 4-hour free-cancellation boundary (docs/final-product.md §17) — was 180
  // (3h) under the pre-pivot spec (docs/uranium.md).
  CANCEL_WINDOW_MINUTES: Joi.number().default(240),
  // Fallback only — see configuration.ts's `fee` namespace doc comment.
  // 500,000 Rial = 50,000 Toman, final-product.md §6's working default.
  DEFAULT_BOOKING_FEE_RIAL: Joi.number().default(500000),
  // Off until a real gateway is wired up. See configuration.ts `payments`.
  PAYMENTS_ENABLED: Joi.boolean().default(false),
  MIN_LEAD_TIME_MINUTES: Joi.number().default(60),
  // Must stay in step with the clients app's ROW_MINUTES (30).
  SLOT_GRANULARITY_MINUTES: Joi.number().default(30),
  MAX_BOOKING_HORIZON_DAYS: Joi.number().default(60),
  BUFFER_MINUTES_DEFAULT: Joi.number().default(0),
  OUTCOME_WINDOW_HOURS: Joi.number().default(48),
  PAYOUT_CRON: Joi.string().default('0 3 1,15 * *'),
  RECONCILIATION_CRON: Joi.string().default('30 0 * * *'),
  // Revenue lines ship dark. Default false everywhere, including production.
  FEATURE_SUBSCRIPTIONS: Joi.boolean().default(false),
  FEATURE_VISIBILITY: Joi.boolean().default(false),
  FEATURE_SMS_PACKAGES: Joi.boolean().default(false),
  // ─── Inbound leads ────────────────────────────────────────────────────
  LEADS_ENABLED: Joi.boolean().default(false),
  // Required the moment the feature is on, and pattern-checked: a typo here
  // does not fail, it quietly sends every lead for a week to a stranger.
  LEADS_NOTIFY_PHONE: Joi.string()
    .pattern(/^\+989\d{9}$/)
    .when('LEADS_ENABLED', {
      is: true,
      then: Joi.required(),
      otherwise: Joi.optional().allow(''),
    })
    .messages({
      'string.pattern.base':
        'LEADS_NOTIFY_PHONE must be an Iranian mobile in E.164 form, e.g. +989123456789',
    }),
  LEADS_MAX_PER_IP_PER_DAY: Joi.number().default(5),
  LEADS_MAX_PER_PHONE_PER_DAY: Joi.number().default(2),

  THROTTLE_OTP_PER_PHONE_PER_HOUR: Joi.number().default(5),
  THROTTLE_OTP_PER_IP_PER_HOUR: Joi.number().default(20),
  THROTTLE_PUBLIC_PER_IP_PER_MINUTE: Joi.number().default(60),
  THROTTLE_PAYMENT_CALLBACK_PER_IP_PER_MINUTE: Joi.number().default(30),
  THROTTLE_API_PER_IP_PER_MINUTE: Joi.number().default(120),
  DEFAULT_LANG: Joi.string().valid('en', 'fa').default('fa'),
  OTP_PEPPER: Joi.string().min(16).required(),
  UPLOAD_DIR: Joi.string().default('./uploads'),
  UPLOAD_MAX_PHOTOS: Joi.number().default(12),
  PUBLIC_BASE_URL: Joi.string().uri().default('http://localhost:3000'),

  // Storage. `valid()` rather than a permissive string: an unknown driver must
  // fail at boot, not resolve to a default. A silent fallback here is the same
  // class of bug that made PAYMENT_PROVIDER=vandar use the mock gateway.
  STORAGE_DRIVER: Joi.string().valid('local', 'minio').default('local'),
  MINIO_ENDPOINT: Joi.string().uri().default('http://localhost:9000'),
  MINIO_REGION: Joi.string().default('us-east-1'),
  MINIO_ROOT_USER: Joi.string().allow('').optional(),
  MINIO_ROOT_PASSWORD: Joi.string().allow('').optional(),
  // Required only when the driver is actually minio, so a local-disk
  // deployment is not forced to invent credentials it will never use.
  MINIO_ACCESS_KEY: Joi.string().when('STORAGE_DRIVER', {
    is: 'minio',
    then: Joi.required(),
    otherwise: Joi.string().allow('').default(''),
  }),
  MINIO_SECRET_KEY: Joi.string().when('STORAGE_DRIVER', {
    is: 'minio',
    then: Joi.required(),
    otherwise: Joi.string().allow('').default(''),
  }),
  MINIO_BUCKET_PUBLIC: Joi.string().default('vaghty-public'),
  MINIO_BUCKET_PRIVATE: Joi.string().default('vaghty-private'),
  MINIO_BUCKET_QUARANTINE: Joi.string().default('vaghty-quarantine'),
  /**
   * Exact browser origins allowed to read vaghty-public cross-origin. Read by
   * scripts/ops/minio-bootstrap.ts, not by the app itself — MinIO enforces
   * CORS server-side (MINIO_API_CORS_ALLOW_ORIGIN), and this is the value the
   * bootstrap script probes the running server against.
   */
  MINIO_CORS_ORIGINS: Joi.string().default(
    'http://localhost:5173,http://localhost:5174,http://localhost:5175',
  ),
  MINIO_PUBLIC_BASE_URL: Joi.string()
    .uri()
    .default('http://localhost:9000/vaghty-public'),
  MINIO_PRESIGN_TTL_SECONDS: Joi.number().min(30).max(3600).default(120),

  // Reverse proxy. A comma-separated CIDR list, or empty to trust nothing.
  // `true` is deliberately NOT accepted — see doc 04 S1.
  TRUSTED_PROXY_CIDRS: Joi.string()
    .allow('')
    .default('')
    .custom((value: string, helpers) => {
      const lowered = value.trim().toLowerCase();
      if (lowered === 'true' || lowered === '*') {
        return helpers.error('any.invalid');
      }
      return value;
    })
    .messages({
      'any.invalid':
        'TRUSTED_PROXY_CIDRS must be a CIDR list, never `true` or `*` — trusting every hop ' +
        'derives request.ip from a client-supplied header and voids every IP rate limit.',
    }),

  // Database pool. Timeouts are bounded so a typo cannot disable them.
  DB_POOL_MAX: Joi.number().min(2).max(200).default(20),
  DB_STATEMENT_TIMEOUT_MS: Joi.number().min(1000).max(120_000).default(10_000),
  DB_IDLE_IN_TXN_TIMEOUT_MS: Joi.number()
    .min(1000)
    .max(120_000)
    .default(15_000),
  ADMIN_SEED_PHONE: Joi.string().default('+989000000000'),
  ADMIN_SEED_NAME: Joi.string().default('Vaghty Admin'),
  // ⚠️ In production this MUST be on the domain registered with Vandar, or
  // /api/v4/send refuses to open a checkout session (docs/vandar.md §3.1).
  // Not validated further here — only Vandar knows which domain is registered,
  // and a regex guessing at it would reject a legitimate staging host.
  FRONTEND_PAYMENT_CALLBACK_URL: Joi.string()
    .uri()
    .default('http://localhost:5173/payment/callback'),
  FRONTEND_PAYMENT_SUCCESS_URL: Joi.string()
    .uri()
    .default('http://localhost:5173/payment/success'),
  FRONTEND_PAYMENT_FAILURE_URL: Joi.string()
    .uri()
    .default('http://localhost:5173/payment/failure'),
  // Origin of the clients SPA. Used to build canonical/og:url in the crawler
  // preview served for vaghty.com/:username link unfurls.
  FRONTEND_APP_ORIGIN: Joi.string().uri().default('http://localhost:5173'),
  // Optional in dev (main.ts falls back to reflecting every origin). In
  // production an unset value would silently lock CORS to deny-all (main.ts's
  // `?? false` fallback) rather than fail the boot — required here instead,
  // matching the OTP_PEPPER-style "fail loudly on bad config" convention.
  CORS_ORIGIN: Joi.string()
    .optional()
    .allow('')
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string().required().min(1),
    }),
});
