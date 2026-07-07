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
}

export enum PaymentStatus {
  PENDING = 'pending',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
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
  PAYOUT_SENT = 'payout_sent',
  // Additions — needed by admin approval (Phase 15), outcome recording
  // (Phase 11) and the paid-but-hold-expired edge case (Phase 12):
  PROVIDER_APPROVED = 'provider_approved',
  NO_SHOW_RECORDED = 'no_show_recorded',
  PAYMENT_ISSUE_APOLOGY = 'payment_issue_apology',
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
