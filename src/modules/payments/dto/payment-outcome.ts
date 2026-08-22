/**
 * What happened when a gateway callback was settled server-to-server.
 *
 * A discriminated union rather than `{ ok, pending? }` so the compiler forces
 * both transports — the redirect handler and the JSON verify endpoint — to
 * handle every branch, and neither can read a `reservationId` off an
 * `unknown` outcome by accident.
 *
 * ── WHY `pending` IS NOT `failed` ─────────────────────────────────────────
 *
 * `pending` means the gateway could not be reached, or answered ambiguously,
 * and a retry is queued. The payer's money may genuinely have been taken. A UI
 * that shows "payment failed" here invites a second payment for the same
 * booking, which is the single worst outcome this flow has — worse than
 * showing nothing at all. It is a distinct state so that mistake is not
 * available.
 */
export type PaymentOutcome =
  | {
      /** No payment row matches the reference. Nothing to do, nothing to show. */
      readonly state: 'unknown';
    }
  | {
      readonly state: 'succeeded' | 'failed' | 'pending';
      readonly paymentId: string;
      readonly reservationId: string;
      readonly amountRial: number;
    };
