/**
 * Name of the Kavenegar Verify/Lookup template the OTP SMS is rendered from.
 * The template itself is created by hand in the Kavenegar panel — the API's
 * verify/addtemplate refuses programmatic creation on our account (status 402)
 * and new templates need manual approval regardless. KavenegarTemplateCheck
 * only verifies at boot that a template of this name is present.
 *
 * Defaulted so KAVENEGAR_API_KEY stays the single required Kavenegar variable;
 * register the panel template under this exact name, or override the var to
 * match whatever you named it. Kavenegar requires template names to be English
 * with no spaces or underscores, hence the run-together spelling.
 */
export const DEFAULT_OTP_TEMPLATE = 'vaghtyotp';

export interface Config {
  app: {
    nodeEnv: string;
    port: number;
    isDev: boolean;
    isProd: boolean;
    /**
     * This API's own public origin — where a gateway, a webhook sender or a
     * browser can reach it from outside.
     *
     * Distinct from `uploads.publicBaseUrl` even though both currently read
     * PUBLIC_BASE_URL. The payment callback URL used to be built from the
     * uploads one, which was harmless only while uploads were served by this
     * process. They are not any more — storage moved to MinIO — so the day
     * somebody repoints the uploads origin at a CDN, the payment callback
     * would silently start pointing at the CDN too, and every gateway return
     * would 404 after the money had moved.
     */
    publicBaseUrl: string;
  };
  database: {
    url: string;
    poolMax: number;
    statementTimeoutMs: number;
    idleInTransactionTimeoutMs: number;
  };
  redis: {
    url: string;
  };
  jwt: {
    accessSecret: string;
    accessTtl: string;
    refreshSecret: string;
    refreshTtl: string;
  };
  otp: {
    ttlSeconds: number;
    length: number;
    maxAttempts: number;
    pepper: string;
  };
  sms: {
    provider: 'kavenegar' | 'mock';
    kavenegarApiKey?: string;
    kavenegarSender?: string;
    kavenegarOtpTemplate?: string;
  };
  payment: {
    provider: 'zarinpal' | 'vandar' | 'mock';
    zarinpalMerchantId?: string;
    zarinpalSandbox: boolean;
    zarinpalCallbackBaseUrl?: string;
    /**
     * Vandar uses TWO unrelated credentials, and conflating them is the
     * first thing that goes wrong in this integration:
     *
     *  - `apiKey` is the IPG gateway key. It is sent as a BODY parameter to
     *    ipg.vandar.io, is static, and never expires.
     *  - `accessToken` is a dashboard-issued Bearer token for api.vandar.io
     *    (settlement, refund, balance, inquiry). It expires after 5 DAYS and
     *    is rotated with a refresh token that expires after 10.
     *
     * The tokens here are BOOTSTRAP values only: VandarTokenService persists
     * the rotating pair and is authoritative once seeded, because a token
     * refreshed at runtime cannot be written back to a .env file.
     */
    vandar: {
      apiKey?: string;
      /** The `:business` path segment — a name, not a secret. */
      businessName?: string;
      baseUrl: string;
      ipgBaseUrl: string;
      /**
       * The gateway's real minimum, in Rial. Configurable because Vandar's
       * published figure (1,000) is wrong by 16x and the true value is a
       * business parameter they can change without telling us.
       */
      ipgMinAmountRial: number;
      /** Cron for the scheduled token rotation. */
      tokenRefreshCron: string;
      bootstrapAccessToken?: string;
      bootstrapRefreshToken?: string;
      /**
       * Per-product capability flags. Vandar enables settlement, refund and
       * instant settlement per account, so a port whose product is not
       * provisioned must fail with GATEWAY_CAPABILITY_NOT_PROVISIONED rather
       * than with an opaque 403 halfway through a payout run.
       */
      settlementEnabled: boolean;
      refundEnabled: boolean;
      instantSettlementEnabled: boolean;
    };
  };
  currency: {
    unit: 'IRR' | 'TMN';
  };
  hold: {
    ttlSeconds: number;
  };
  /**
   * The 4-hour boundary between "cancel free" and "10/90 late-cancel split"
   * (docs/final-product.md §17) — no longer a hard cutoff that blocks
   * cancellation outright (that was the pre-pivot model; see
   * docs/uranium.md). settlement.calculator.ts is the only place this value
   * changes behavior.
   */
  cancel: {
    windowMinutes: number;
  };
  /**
   * Fallback fee (Rial) used only if PlatformSettingsService finds no
   * platform_settings row yet — e.g. a fresh database before an admin has
   * ever set one via POST /admin/settings/fee. Never read directly by
   * ReservationsService; always goes through PlatformSettingsService so the
   * fee-snapshot-on-hold-creation rule (docs/roadmap-v1-core.md §1.2) has
   * exactly one source.
   */
  fee: {
    defaultBookingFeeRial: number;
  };
  /**
   * Master switch for anything that requires money to change hands.
   *
   * Defaults to FALSE: Vaghty has no live payment gateway yet, and a booking
   * that cannot be paid for must not be created at all — a `held` row nobody
   * can ever confirm just blocks a slot until it expires. While this is off,
   * only zero-price (free) services are bookable; they confirm immediately
   * with no payment and no platform fee. Flip to true in the same change that
   * ships the gateway adapter.
   */
  payments: {
    enabled: boolean;
  };
  booking: {
    minLeadTimeMinutes: number;
    maxBookingHorizonDays: number;
    bufferMinutesDefault: number;
    /**
     * The grid clients book on, in minutes. `next-available` snaps its answer
     * onto this so the returned instant is one the booking UI can actually
     * render — the clients app draws a 30-minute grid, and an unaligned
     * answer is unusable to it. Changing this must be done in step with the
     * frontend's ROW_MINUTES.
     */
    slotGranularityMinutes: number;
  };
  outcome: {
    windowHours: number;
  };
  payout: {
    cron: string;
  };
  reconciliation: {
    cron: string;
  };
  /**
   * Non-GMV revenue lines (revenue doc §5). Built now, off by default: the
   * booking loop has to be trustworthy before the platform starts selling
   * placement inside it, and shipping the code dark means the switch is a
   * config change rather than a release.
   */
  features: {
    subscriptions: boolean;
    visibility: boolean;
    smsPackages: boolean;
  };
  leads: {
    enabled: boolean;
    notifyPhone: string;
    maxPerIpPerDay: number;
    maxPerPhonePerDay: number;
  };
  throttle: {
    otpPerPhonePerHour: number;
    otpPerIpPerHour: number;
    publicPerIpPerMinute: number;
    paymentCallbackPerIpPerMinute: number;
    apiPerIpPerMinute: number;
  };
  i18n: {
    defaultLang: 'en' | 'fa';
  };
  uploads: {
    dir: string;
    maxPhotos: number;
    publicBaseUrl: string;
  };
  storage: {
    /** 'local' | 'minio'. Bound by an explicit map that fails fast on anything else. */
    driver: string;
    minio: {
      endpoint: string;
      region: string;
      accessKey: string;
      secretKey: string;
      bucketPublic: string;
      bucketPrivate: string;
      /** Where browsers load public objects from — the bucket/CDN edge, not the API. */
      publicBaseUrl: string;
      presignTtlSeconds: number;
    };
  };
  security: {
    /**
     * CIDRs of reverse proxies permitted to set X-Forwarded-For. Empty = trust
     * nothing. Never `true`: that derives request.ip from a client-controlled
     * header and voids every IP rate limit (doc 04 S1).
     */
    trustedProxyCidrs: string[];
  };
  frontend: {
    /**
     * Where the gateway returns the payer.
     *
     * ⚠️ **Must be on the domain registered with Vandar**, or `/api/v4/send`
     * refuses to open a session at all (docs/vandar.md §3.1, §4.1). This is
     * why `PAYMENT_PROVIDER=vandar` cannot work from a developer machine, and
     * why it is its own setting rather than being derived from the API's
     * origin: the page the payer lands on is served by the frontend, on the
     * public domain, while the API may sit behind a different host entirely.
     */
    paymentCallbackUrl: string;
    paymentSuccessUrl: string;
    paymentFailureUrl: string;
    /**
     * Origin of the clients app — `https://vaghty.com`.
     *
     * Used to build canonical and og:url values in the crawler preview
     * (GET /public/providers/:username/preview). Deliberately its own setting
     * rather than derived from the payment URLs: those point at specific
     * paths, and parsing an origin back out of one would break silently the
     * day a gateway needs a path on a different host.
     */
    appOrigin: string;
  };
  adminSeed: {
    phone: string;
    name: string;
  };
}

export default (): Config => ({
  app: {
    nodeEnv: process.env.NODE_ENV || 'development',
    port: parseInt(process.env.PORT || '3000', 10),
    isDev: process.env.NODE_ENV !== 'production',
    isProd: process.env.NODE_ENV === 'production',
    publicBaseUrl: process.env.PUBLIC_BASE_URL || 'http://localhost:3000',
  },
  database: {
    url: process.env.DATABASE_URL || '',
    poolMax: parseInt(process.env.DB_POOL_MAX || '20', 10),
    statementTimeoutMs: parseInt(
      process.env.DB_STATEMENT_TIMEOUT_MS || '10000',
      10,
    ),
    idleInTransactionTimeoutMs: parseInt(
      process.env.DB_IDLE_IN_TXN_TIMEOUT_MS || '15000',
      10,
    ),
  },
  redis: {
    url: process.env.REDIS_URL || '',
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || '',
    accessTtl: process.env.JWT_ACCESS_TTL || '15m',
    refreshSecret: process.env.JWT_REFRESH_SECRET || '',
    refreshTtl: process.env.JWT_REFRESH_TTL || '30d',
  },
  otp: {
    ttlSeconds: parseInt(process.env.OTP_TTL_SECONDS || '120', 10),
    length: parseInt(process.env.OTP_LENGTH || '5', 10),
    maxAttempts: parseInt(process.env.OTP_MAX_ATTEMPTS || '6', 10),
    pepper: process.env.OTP_PEPPER || '',
  },
  sms: {
    provider: (process.env.SMS_PROVIDER || 'mock') as 'kavenegar' | 'mock',
    kavenegarApiKey: process.env.KAVENEGAR_API_KEY,
    kavenegarSender: process.env.KAVENEGAR_SENDER,
    kavenegarOtpTemplate:
      process.env.KAVENEGAR_OTP_TEMPLATE || DEFAULT_OTP_TEMPLATE,
  },
  payment: {
    provider: (process.env.PAYMENT_PROVIDER || 'mock') as
      'zarinpal' | 'vandar' | 'mock',
    zarinpalMerchantId: process.env.ZARINPAL_MERCHANT_ID,
    zarinpalSandbox: process.env.ZARINPAL_SANDBOX === 'true',
    zarinpalCallbackBaseUrl: process.env.ZARINPAL_CALLBACK_BASE_URL,
    vandar: {
      apiKey: process.env.VANDAR_API_KEY,
      businessName: process.env.VANDAR_BUSINESS_NAME,
      baseUrl: process.env.VANDAR_BASE_URL || 'https://api.vandar.io',
      ipgBaseUrl: process.env.VANDAR_IPG_BASE_URL || 'https://ipg.vandar.io',
      ipgMinAmountRial: parseInt(
        process.env.VANDAR_IPG_MIN_AMOUNT_RIAL || '16200',
        10,
      ),
      tokenRefreshCron: process.env.VANDAR_TOKEN_REFRESH_CRON || '0 */6 * * *',
      bootstrapAccessToken: process.env.VANDAR_ACCESS_TOKEN,
      bootstrapRefreshToken: process.env.VANDAR_REFRESH_TOKEN,
      settlementEnabled: process.env.VANDAR_SETTLEMENT_ENABLED === 'true',
      refundEnabled: process.env.VANDAR_REFUND_ENABLED === 'true',
      instantSettlementEnabled:
        process.env.VANDAR_INSTANT_SETTLEMENT_ENABLED === 'true',
    },
  },
  currency: {
    unit: (process.env.CURRENCY_UNIT || 'IRR') as 'IRR' | 'TMN',
  },
  hold: {
    ttlSeconds: parseInt(process.env.HOLD_TTL_SECONDS || '600', 10),
  },
  cancel: {
    windowMinutes: parseInt(process.env.CANCEL_WINDOW_MINUTES || '240', 10),
  },
  fee: {
    defaultBookingFeeRial: parseInt(
      process.env.DEFAULT_BOOKING_FEE_RIAL || '500000',
      10,
    ),
  },
  payments: {
    // Opt-in, not opt-out: an unset env must never accidentally expose a
    // checkout that cannot complete.
    enabled: process.env.PAYMENTS_ENABLED === 'true',
  },
  booking: {
    slotGranularityMinutes: parseInt(
      process.env.SLOT_GRANULARITY_MINUTES || '30',
      10,
    ),
    minLeadTimeMinutes: parseInt(process.env.MIN_LEAD_TIME_MINUTES || '60', 10),
    maxBookingHorizonDays: parseInt(
      process.env.MAX_BOOKING_HORIZON_DAYS || '60',
      10,
    ),
    bufferMinutesDefault: parseInt(
      process.env.BUFFER_MINUTES_DEFAULT || '0',
      10,
    ),
  },
  outcome: {
    windowHours: parseInt(process.env.OUTCOME_WINDOW_HOURS || '48', 10),
  },
  features: {
    subscriptions: process.env.FEATURE_SUBSCRIPTIONS === 'true',
    visibility: process.env.FEATURE_VISIBILITY === 'true',
    smsPackages: process.env.FEATURE_SMS_PACKAGES === 'true',
  },
  reconciliation: {
    // 04:00 Tehran daily — after the payout window closes and before anyone
    // is awake to be affected by a slow aggregate query.
    cron: process.env.RECONCILIATION_CRON || '30 0 * * *',
  },
  payout: {
    cron: process.env.PAYOUT_CRON || '0 3 1,15 * *',
  },
  leads: {
    enabled: process.env.LEADS_ENABLED === 'true',
    // E.164. Kept as-is here; KavenegarSmsProvider converts to the local 09…
    // form its API wants via toLocalIranFormat().
    notifyPhone: process.env.LEADS_NOTIFY_PHONE || '',
    maxPerIpPerDay: parseInt(process.env.LEADS_MAX_PER_IP_PER_DAY || '5', 10),
    maxPerPhonePerDay: parseInt(
      process.env.LEADS_MAX_PER_PHONE_PER_DAY || '2',
      10,
    ),
  },
  throttle: {
    otpPerPhonePerHour: parseInt(
      process.env.THROTTLE_OTP_PER_PHONE_PER_HOUR || '5',
      10,
    ),
    otpPerIpPerHour: parseInt(
      process.env.THROTTLE_OTP_PER_IP_PER_HOUR || '20',
      10,
    ),
    publicPerIpPerMinute: parseInt(
      process.env.THROTTLE_PUBLIC_PER_IP_PER_MINUTE || '60',
      10,
    ),
    // Tighter than 'public' — the gateway calls this endpoint, not a browser,
    // so legitimate traffic volume is inherently low (roadmap §G: ~30/min/IP).
    paymentCallbackPerIpPerMinute: parseInt(
      process.env.THROTTLE_PAYMENT_CALLBACK_PER_IP_PER_MINUTE || '30',
      10,
    ),
    // Generous catch-all floor for every authenticated route with no
    // bespoke tier (reservations, clients, providers, payouts, admin) —
    // defense against a leaked/compromised token or blunt abuse, not a
    // precision limit (roadmap §G: "everything else generous defaults").
    apiPerIpPerMinute: parseInt(
      process.env.THROTTLE_API_PER_IP_PER_MINUTE || '120',
      10,
    ),
  },
  i18n: {
    defaultLang: (process.env.DEFAULT_LANG || 'fa') as 'en' | 'fa',
  },
  uploads: {
    dir: process.env.UPLOAD_DIR || './uploads',
    maxPhotos: parseInt(process.env.UPLOAD_MAX_PHOTOS || '12', 10),
    publicBaseUrl: process.env.PUBLIC_BASE_URL || 'http://localhost:3000',
  },
  storage: {
    driver: process.env.STORAGE_DRIVER || 'local',
    minio: {
      endpoint: process.env.MINIO_ENDPOINT || 'http://localhost:9000',
      region: process.env.MINIO_REGION || 'us-east-1',
      accessKey: process.env.MINIO_ACCESS_KEY || '',
      secretKey: process.env.MINIO_SECRET_KEY || '',
      bucketPublic: process.env.MINIO_BUCKET_PUBLIC || 'vaghty-public',
      bucketPrivate: process.env.MINIO_BUCKET_PRIVATE || 'vaghty-private',
      publicBaseUrl:
        process.env.MINIO_PUBLIC_BASE_URL ||
        'http://localhost:9000/vaghty-public',
      presignTtlSeconds: parseInt(
        process.env.MINIO_PRESIGN_TTL_SECONDS || '120',
        10,
      ),
    },
  },
  security: {
    // Split/trim/drop-empties so `TRUSTED_PROXY_CIDRS=` yields [] rather than
    // [''] — an empty string entry would be a CIDR nothing matches, but the
    // array being non-empty changes how main.ts configures Fastify.
    trustedProxyCidrs: (process.env.TRUSTED_PROXY_CIDRS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  frontend: {
    paymentCallbackUrl:
      process.env.FRONTEND_PAYMENT_CALLBACK_URL ||
      'http://localhost:5173/payment/callback',
    paymentSuccessUrl:
      process.env.FRONTEND_PAYMENT_SUCCESS_URL ||
      'http://localhost:5173/payment/success',
    paymentFailureUrl:
      process.env.FRONTEND_PAYMENT_FAILURE_URL ||
      'http://localhost:5173/payment/failure',
    // Trailing slashes stripped so `${appOrigin}/${username}` never yields a
    // double slash — a canonical URL that differs from the real one by a
    // slash is a duplicate-content signal, not a cosmetic issue.
    appOrigin: (
      process.env.FRONTEND_APP_ORIGIN || 'http://localhost:5173'
    ).replace(/\/+$/, ''),
  },
  adminSeed: {
    phone: process.env.ADMIN_SEED_PHONE || '+989000000000',
    name: process.env.ADMIN_SEED_NAME || 'Vaghty Admin',
  },
});
