// Central home for every enum used across entities. Keeping them here (rather
// than scattered per-module) makes it trivial to see every valid state a given
// concept can be in, and avoids circular-import headaches between modules that
// reference each other's status values.

export enum ProviderStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  SUSPENDED = 'suspended',
}

export enum SubscriptionStatus {
  TRIALING = 'trialing',
  ACTIVE = 'active',
  EXPIRED = 'expired',
  SUSPENDED = 'suspended',
}

/**
 * Deliberately NOT a native Postgres enum. The product brief describes this as
 * an open-ended, growing list ("barbers, makeup artists, tattoo artists, and
 * people like this"), so it's modeled as a checked varchar instead on the
 * Provider entity — adding a category later is an ALTER TABLE DROP/ADD
 * CONSTRAINT, not a Postgres enum-type migration. Keep this TS enum and the
 * entity's @Check() list in sync by hand.
 */
export enum ProviderCategory {
  BARBER = 'barber',
  TATTOO_ARTIST = 'tattoo_artist',
  MAKEUP_ARTIST = 'makeup_artist',
  OTHER = 'other',
}

export enum ExceptionType {
  DAY_OFF = 'day_off',
  CUSTOM_BLOCK = 'custom_block',
}

export enum ReservationStatus {
  HELD = 'held',
  CONFIRMED = 'confirmed',
  COMPLETED = 'completed',
  NO_SHOW_CLIENT = 'no_show_client',
  NO_SHOW_PROVIDER = 'no_show_provider',
  CANCELLED_CLIENT = 'cancelled_client',
  CANCELLED_PROVIDER = 'cancelled_provider',
}

export enum CancelledBy {
  CLIENT = 'client',
  PROVIDER = 'provider',
}

export enum PaymentGateway {
  ZARINPAL = 'zarinpal',
  IDPAY = 'idpay',
  ZIBAL = 'zibal',
  VANDAR = 'vandar',
}

/**
 * What a payment is FOR. A booking can now be paid in two instalments — the
 * deposit at booking, and the remainder at the chair — so `reservationId`
 * alone no longer identifies a payment. Uniqueness moved to
 * (reservationId, purpose): still exactly one deposit per booking, and at
 * most one remainder.
 */
export enum PaymentPurpose {
  DEPOSIT = 'deposit',
  REMAINDER = 'remainder',
}

export enum PaymentStatus {
  PENDING = 'pending',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
  REFUNDED = 'refunded',
}

/**
 * Tracks a SUCCEEDED payment's money through the Vandar escrow wallet
 * (docs/final-product.md §8): `held` from the moment payment succeeds until
 * a settlement decision is known; `released` once SettlementService has
 * decided the provider/platform get some or all of it (the payout
 * aggregation then performs the actual gateway release call); `refunded`
 * when the settlement decision is a full refund to the client's wallet —
 * nothing left in escrow for this reservation, so there is nothing left to
 * release. A partial (late-cancellation) split is still `released`: the
 * client's share is a wallet credit recorded in the ledger, not a distinct
 * escrow state — this column only tracks whether provider/platform money is
 * still sitting in escrow or has moved.
 */
export enum EscrowStatus {
  HELD = 'held',
  RELEASED = 'released',
  REFUNDED = 'refunded',
}

export enum PayoutStatus {
  PENDING = 'pending',
  PAID = 'paid',
}

export enum NotificationChannel {
  SMS = 'sms',
}

export enum NotificationTemplate {
  OTP_CODE = 'otp_code',
  RESERVATION_CONFIRMED = 'reservation_confirmed',
  RESERVATION_CANCELLED = 'reservation_cancelled',
  REMINDER_24H = 'reminder_24h',
  REMINDER_2H = 'reminder_2h',
  // Provider-facing counterparts. Separate templates rather than reusing the
  // client ones because the copy is not symmetrical: a client is reminded who
  // they are visiting, a provider who is coming to them.
  PROVIDER_REMINDER_24H = 'provider_reminder_24h',
  PROVIDER_REMINDER_2H = 'provider_reminder_2h',
  PAYOUT_SENT = 'payout_sent',
  // Additions — needed by admin approval (Phase 15), outcome recording
  // (Phase 11) and the paid-but-hold-expired edge case (Phase 12):
  PROVIDER_APPROVED = 'provider_approved',
  NO_SHOW_RECORDED = 'no_show_recorded',
  PAYMENT_ISSUE_APOLOGY = 'payment_issue_apology',
  // «درخواست تسویه» — the provider asking the client to settle the balance.
  SETTLEMENT_REQUESTED = 'settlement_requested',
}

/**
 * What an inbound lead wants. Deliberately NOT a free-text field: the topic is
 * the one part of a lead the operator triages on, and it arrives by SMS where
 * there is no room to read a paragraph before deciding whether to call back.
 */
export enum LeadTopic {
  INVESTMENT = 'investment',
  PARTNERSHIP = 'partnership',
  OTHER = 'other',
}

/** Which form a lead came from. One table, more than one entry point. */
export enum LeadSource {
  INVESTORS_PAGE = 'investors_page',
  LANDING = 'landing',
}

export enum NotificationStatus {
  PENDING = 'pending',
  SENT = 'sent',
  FAILED = 'failed',
}

export enum DisputeStatus {
  OPEN = 'open',
  RESOLVED = 'resolved',
}

export enum DisputeResolution {
  UPHELD = 'upheld',
  OVERTURNED = 'overturned',
}

export enum OtpPurpose {
  CLIENT_LOGIN = 'client_login',
  PROVIDER_LOGIN = 'provider_login',
  ADMIN_LOGIN = 'admin_login',
}

export enum AuthSubjectType {
  CLIENT = 'client',
  PROVIDER = 'provider',
  ADMIN = 'admin',
}

/**
 * Language for SMS and other out-of-band messages sent to a Client/Provider.
 * HTTP responses use the per-request resolved language (nestjs-i18n
 * resolvers) instead — this enum exists specifically because queue
 * processors sending SMS have no HTTP request to resolve a language from.
 */
export enum Language {
  EN = 'en',
  FA = 'fa',
}

// ─────────────────────────────────────────────────────────────────────────
// Money layer — the deposit/escrow/ledger model (docs/سند-مدل-درآمدی-Vaghty.md,
// docs/api-gap.md §4.4). Everything below arrived with the generation-3 pivot.
// ─────────────────────────────────────────────────────────────────────────

/**
 * Standard accounting classification. It decides the SIGN CONVENTION: assets
 * and expenses increase with positive postings, liabilities and revenue
 * increase with negative ones. Every journal entry sums to zero across all
 * legs regardless of type, which is what makes the deferred zero-sum trigger
 * a complete check rather than a heuristic.
 */
export enum LedgerAccountType {
  ASSET = 'asset',
  LIABILITY = 'liability',
  REVENUE = 'revenue',
  EXPENSE = 'expense',
}

/**
 * Every distinct bucket money can sit in. `kind` plus (ownerType, ownerId) is
 * unique, so there is exactly one CLIENT_WALLET per client, one ESCROW per
 * reservation, and one of each singleton platform account.
 *
 * CASH_VANDAR mirrors the real balance in our Vandar business wallet and is
 * the only account the nightly reconciler compares against the outside world.
 * CASH_IN_TRANSIT holds money a gateway has confirmed but not yet placed in
 * the wallet, so a settlement window can never make the books look short.
 */
export enum LedgerAccountKind {
  CASH_VANDAR = 'cash_vandar',
  CASH_IN_TRANSIT = 'cash_in_transit',
  CLIENT_WALLET = 'client_wallet',
  PROVIDER_WALLET = 'provider_wallet',
  ESCROW = 'escrow',
  REVENUE_GUARANTEE_FEE = 'revenue_guarantee_fee',
  REVENUE_COMMISSION = 'revenue_commission',
  REVENUE_INSTANT_SETTLEMENT = 'revenue_instant_settlement',
  REVENUE_SUBSCRIPTION = 'revenue_subscription',
  REVENUE_VISIBILITY = 'revenue_visibility',
  EXPENSE_GATEWAY_WAGE = 'expense_gateway_wage',
  EXPENSE_SETTLEMENT_WAGE = 'expense_settlement_wage',
  EXPENSE_COMPENSATION = 'expense_compensation',
}

/**
 * Deliberately generic rather than three nullable FK columns: a future
 * Business → Branch → Staff hierarchy (the زنجیره‌ای plan) must be able to own
 * a wallet without migrating the ledger. RESERVATION is how escrow accounts
 * are addressed — escrow belongs to a booking, not to a person.
 */
export enum LedgerOwnerType {
  CLIENT = 'client',
  PROVIDER = 'provider',
  PLATFORM = 'platform',
  RESERVATION = 'reservation',
}

/** What a journal entry represents. Also the audit label an admin reads. */
export enum LedgerTransactionKind {
  BOOKING_CAPTURE = 'booking_capture',
  REMAINDER_CAPTURE = 'remainder_capture',
  ESCROW_RELEASE = 'escrow_release',
  CANCELLATION_SETTLEMENT = 'cancellation_settlement',
  PROVIDER_FAULT_REFUND = 'provider_fault_refund',
  COMPENSATION = 'compensation',
  WALLET_APPLIED_TO_BOOKING = 'wallet_applied_to_booking',
  PAYOUT = 'payout',
  PAYOUT_REVERSAL = 'payout_reversal',
  CARD_REFUND = 'card_refund',
  GATEWAY_WAGE = 'gateway_wage',
  MANUAL_ADJUSTMENT = 'manual_adjustment',
  SUBSCRIPTION_CHARGE = 'subscription_charge',
  VISIBILITY_CHARGE = 'visibility_charge',
}

/**
 * The unpaid part of a booking when the client chose a deposit below 100%.
 * SETTLED_OFFLINE is recorded but never escrowed — it exists so GMV stays
 * visible (revenue doc §2.3 calls in-person settlement the platform's blind
 * spot), and it is always flagged as provider-asserted, not verified.
 */
export enum RemainderStatus {
  NOT_DUE = 'not_due',
  PENDING = 'pending',
  PAID_ONLINE = 'paid_online',
  SETTLED_OFFLINE = 'settled_offline',
  WAIVED = 'waived',
}

/**
 * How a booking reached us — the input to the first-booking commission rule.
 * DEEPLINK and PROVIDER_MANUAL are always 0% commission: the provider brought
 * that client themselves, and charging for it is what pushes salons to book
 * around the platform (revenue doc §6.1, the "دیپ‌لینک ۰٪" sales weapon).
 */
export enum AttributionSource {
  CATALOG = 'catalog',
  DEEPLINK = 'deeplink',
  DIRECT = 'direct',
  SHARED = 'shared',
  PROVIDER_MANUAL = 'provider_manual',
}

/** Lifecycle of a درخواست تسویه pay-link for the outstanding remainder. */
export enum SettlementRequestStatus {
  PENDING = 'pending',
  PAID = 'paid',
  EXPIRED = 'expired',
  CANCELLED = 'cancelled',
}

/**
 * Mirrors Vandar's own settlement statuses verbatim, misspelling included
 * (`CANCELED`, one L) — this column stores what the gateway told us, so
 * "correcting" the spelling would make comparison against their API lie.
 */
export enum VandarSettlementStatus {
  PENDING = 'PENDING',
  DONE = 'DONE',
  CANCELED = 'CANCELED',
  RETURNED = 'RETURNED',
}

/** Lifecycle of an admin-initiated refund back to the original card. */
export enum RefundRequestStatus {
  PENDING = 'pending',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
}

/**
 * Behavioural credibility band (revenue doc §4.5). Drives the client's
 * effective deposit floor: RESTRICTED means a 100% floor at every provider.
 * This is the data asset the doc argues no Iranian competitor can copy,
 * because it needs transaction history rather than features.
 */
export enum CredibilityTier {
  NEW = 'new',
  GOOD = 'good',
  WATCH = 'watch',
  RESTRICTED = 'restricted',
  SUSPENDED = 'suspended',
}

/** Non-money consumables sold on plans and rechargeable separately. */
export enum CreditKind {
  SMS = 'sms',
  VISIBILITY = 'visibility',
}

/** Paid placement types (revenue doc §5.1). Subject to the 1-in-5 density cap. */
export enum VisibilityPlacementType {
  NEIGHBORHOOD_TOP = 'neighborhood_top',
  CATEGORY_TOP = 'category_top',
  BADGE = 'badge',
  PROMO_CAMPAIGN = 'promo_campaign',
}

/**
 * Plan tiers (revenue doc §5.3). Never per-seat — a salon with eight staff
 * pays the same as one with two; the doc calls per-seat "کشنده" in Iran
 * because it taxes exactly the growth the platform wants.
 */
export enum SubscriptionPlanCode {
  FREE = 'free',
  PRO = 'pro',
  CHAIN = 'chain',
}

/**
 * Every admin-tunable money knob. Values live in `platform_settings` as an
 * append-only history, so "the current value" is simply the newest row for a
 * key and every past change stays auditable (who, when, from what, to what).
 *
 * Units are encoded in the name and never left to inference: `_BP` is basis
 * points (10000 = 100%), `_RIAL` is integer Rial, `_HOURS`/`_DAYS` are whole
 * units. The revenue doc is explicit that none of these may be hard-coded —
 * Iranian inflation makes any fixed Rial cap stale within 6–12 months
 * (docs/سند-مدل-درآمدی-Vaghty.md §1.3).
 */
export enum PlatformSettingKey {
  /** «ضمانت نوبت» — the client-side fee, 3% of the service price. */
  GUARANTEE_FEE_RATE_BP = 'guarantee_fee_rate_bp',
  /** Cap on that fee. 100,000 Toman; bites only above ~3.3M Toman of service. */
  GUARANTEE_FEE_CAP_RIAL = 'guarantee_fee_cap_rial',
  /** Provider commission on a first booking Vaghty sourced. 10%. */
  COMMISSION_RATE_BP = 'commission_rate_bp',
  /** Absolute platform floor for any deposit. No provider may go below 30%. */
  MIN_DEPOSIT_FLOOR_BP = 'min_deposit_floor_bp',
  /** Cancel earlier than this and the client owes nothing at all. 48h. */
  CANCEL_FAR_HOURS = 'cancel_far_hours',
  /** Inside this, the whole deposit floor is forfeit. 24h. */
  CANCEL_NEAR_HOURS = 'cancel_near_hours',
  /** Penalty between the two boundaries, as a share of the floor. 50%. */
  CANCEL_MID_PENALTY_BP = 'cancel_mid_penalty_bp',
  /** How long escrow waits after the appointment before auto-settling. 24h. */
  DISPUTE_WINDOW_HOURS = 'dispute_window_hours',
  /** Surcharge for skipping the settlement batch window. 1.5%. */
  INSTANT_SETTLEMENT_FEE_BP = 'instant_settlement_fee_bp',
  /** Goodwill credit on provider fault — debited from the PROVIDER, not Vaghty. */
  PROVIDER_COMPENSATION_RATE_BP = 'provider_compensation_rate_bp',
  /** Rolling window over which client no-shows accumulate. 90 days. */
  NO_SHOW_WINDOW_DAYS = 'no_show_window_days',
  /** No-shows within that window before the client's floor jumps to 100%. */
  NO_SHOW_STRIKES_TO_MAX_FLOOR = 'no_show_strikes_to_max_floor',
}

/**
 * Outcome of a nightly reconciliation run.
 *
 * `UNAVAILABLE` is deliberately distinct from `MISMATCH`: not being able to
 * reach Vandar is an operational problem, while a real disagreement between
 * their balance and our ledger is a money-correctness incident. Collapsing
 * the two would let a week of failed API calls look exactly like a week of
 * clean books.
 */
export enum ReconciliationStatus {
  PENDING = 'pending',
  MATCHED = 'matched',
  MISMATCH = 'mismatch',
  UNAVAILABLE = 'unavailable',
}

/** Lifecycle of a paid visibility placement. */
export enum VisibilityPlacementStatus {
  DRAFT = 'draft',
  ACTIVE = 'active',
  PAUSED = 'paused',
  EXHAUSTED = 'exhausted',
  ENDED = 'ended',
}

/**
 * How a placement is charged.
 *
 * CPA is the one the revenue doc argues for: a salon pays when the placement
 * actually produced a booking, which is the only model a small business can
 * evaluate without an analytics team. Time-based is offered because some
 * campaigns (a launch week, a seasonal promo) are bought as reach.
 */
export enum VisibilityPricingModel {
  CPA = 'cpa',
  TIME = 'time',
}

/** Why a provider's credit balance moved. Append-only history. */
export enum CreditEntryReason {
  PLAN_GRANT = 'plan_grant',
  PACK_PURCHASE = 'pack_purchase',
  CONSUMPTION = 'consumption',
  ADMIN_ADJUSTMENT = 'admin_adjustment',
  EXPIRY = 'expiry',
}
