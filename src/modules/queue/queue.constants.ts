/**
 * Names and job-id conventions for every BullMQ queue in the app. Kept in one
 * file so a queue name is never a hand-typed string literal duplicated
 * across a producer and its processor — a typo here would silently split a
 * producer and processor onto two different queues that never talk to each
 * other.
 */
export const QUEUES = {
  HOLD_EXPIRY: 'hold-expiry',
  SMS: 'sms-notifications',
  REMINDERS: 'reminders',
  PAYMENT_VERIFICATION: 'payment-verification',
  PAYOUTS: 'payouts',
  OUTCOME_DEFAULT: 'outcome-default',
  /**
   * Keeps the Vandar Bearer token pair alive. Its access token lives 5 days
   * and its refresh token 10, so without a scheduled rotation a quiet
   * weekend is enough to let the pair lapse — and once the refresh token is
   * gone there is no API recovery, only a human reissuing from the dashboard.
   */
  VANDAR_TOKEN: 'vandar-token',
  /**
   * Releases a reservation's escrow to the provider once the dispute window
   * has passed. Delayed rather than immediate: the client gets a window to
   * contest a no-show before the money becomes the provider's
   * (docs/سند-مدل-درآمدی-Vaghty.md §4.4).
   */
  ESCROW_RELEASE: 'escrow-release',
  /**
   * The nightly proof that the ledger and the real cash pool agree. Runs
   * whether or not anything happened that day: a quiet day with a mismatch
   * is exactly the case worth catching early.
   */
  RECONCILIATION: 'reconciliation',
  /**
   * Delivers an inbound lead to the platform operator by SMS.
   *
   * Its own queue rather than a job on SMS: that queue's processor sends a
   * persisted `notifications` row, and a lead has no row there to send — the
   * recipient is the operator's own phone, which is not an auth subject
   * (notification.entity.ts requires a non-null recipientId). Leads keep their
   * own table, and this keeps NotificationsService.notify() the only writer of
   * `notifications`, exactly as sms-templates.ts requires.
   */
  LEADS: 'leads',
} as const;

/**
 * Deterministic jobIds are the dedupe/cancellation mechanism:
 * - adding a job with an id that's already active/waiting is a no-op (BullMQ
 *   dedupes by id), so a retried "schedule" call from an at-least-once caller
 *   can never create a duplicate job.
 * - delayed jobs tied to a reservation/payment (hold expiry, reminders,
 *   outcome default) can be looked up and removed by id when the underlying
 *   reservation is cancelled/rescheduled/confirmed before they fire.
 *
 * Delimiter is `-`, never `:`: BullMQ's own Job.validateOptions rejects any
 * custom jobId containing `:` unless it splits into exactly 3 parts (a
 * legacy allowance for old repeatable-job ids, per BullMQ's own source
 * comment "TODO: replace this check in next breaking change with
 * include(':')" — i.e. even that 3-part exception is going away). All of
 * these ids are always reconstructed by calling the same builder again for
 * lookup/removal, never parsed back apart, so `-` is a safe, forward-
 * compatible choice with zero behavior change at any call site.
 */
export const jobIds = {
  holdExpiry: (reservationId: string) => `hold-${reservationId}`,
  reminder: (reservationId: string, kind: 't24' | 't2') =>
    `rem-${reservationId}-${kind}`,
  smsForNotification: (notificationId: string) => `sms-${notificationId}`,
  outcomeDefault: (reservationId: string) => `outcome-${reservationId}`,
  paymentVerify: (paymentId: string) => `payverify-${paymentId}`,
  escrowRelease: (reservationId: string) => `release-${reservationId}`,
  /** Dedupes a double-submitted form: the same lead row never sends twice. */
  leadNotification: (leadId: string) => `lead-${leadId}`,
};
