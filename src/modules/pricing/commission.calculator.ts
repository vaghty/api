import { applyBasisPoints } from '../../common/utils/basis-points.util';
import { AttributionSource } from '../../common/enums';

/**
 * The provider commission: 10%, first booking only, and only when Vaghty
 * actually brought the client (docs/سند-مدل-درآمدی-Vaghty.md §6.1).
 *
 * The exemptions are the product, not an edge case. A salon that brings its
 * own client pays nothing, and that "دیپ‌لینک ۰٪" promise is the reason
 * providers have no incentive to book around the platform — §7 makes the
 * argument explicitly: you do not prevent leakage, you remove the motive.
 *
 * Two ways a provider proves the client is theirs:
 *   1. they shared their own deeplink, and the booking carries it;
 *   2. the client's number was already on the provider's roster BEFORE that
 *      client's first booking here.
 *
 * The "before" in (2) is load-bearing and enforced upstream by the roster
 * lookup, not here: without it a provider could upload every client's number
 * after the fact and never pay commission again. This function receives the
 * already-time-checked answer as `clientIsOnProviderRoster`.
 *
 * The commission base is the ORIGINAL booked service price (§4.3). Services
 * added at the chair are not Vaghty's to charge for, and trying to capture
 * them would just teach salons to under-report.
 */

export type CommissionReason =
  | 'first_booking_via_vaghty'
  | 'deeplink'
  | 'provider_roster'
  | 'provider_manual'
  | 'repeat_client';

export interface CommissionInput {
  readonly servicePriceRial: number;
  readonly commissionRateBp: number;
  readonly attributionSource: AttributionSource;
  /** Roster entry that predates this client's first booking with the provider. */
  readonly clientIsOnProviderRoster: boolean;
  /** Any earlier completed booking between this client and this provider. */
  readonly clientHasPriorCompletedBooking: boolean;
}

export interface CommissionDecision {
  readonly applies: boolean;
  readonly reason: CommissionReason;
  readonly amountRial: number;
}

function exempt(reason: CommissionReason): CommissionDecision {
  return { applies: false, reason, amountRial: 0 };
}

export function decideCommission(input: CommissionInput): CommissionDecision {
  // Order matters only for which reason gets reported — any one of these is
  // sufficient on its own. Provenance is checked before history so that a
  // deeplink booking reads as "the provider brought them", which is the more
  // useful explanation when a provider asks why they were not charged.
  if (input.attributionSource === AttributionSource.DEEPLINK) {
    return exempt('deeplink');
  }
  if (input.attributionSource === AttributionSource.PROVIDER_MANUAL) {
    return exempt('provider_manual');
  }
  if (input.clientIsOnProviderRoster) {
    return exempt('provider_roster');
  }
  if (input.clientHasPriorCompletedBooking) {
    return exempt('repeat_client');
  }

  // CATALOG, DIRECT and SHARED all count as Vaghty-sourced. A provider who
  // wants a client exempted has two explicit mechanisms (deeplink, roster);
  // absent either, the client found them through Vaghty.
  return {
    applies: true,
    reason: 'first_booking_via_vaghty',
    amountRial: applyBasisPoints(
      input.servicePriceRial,
      input.commissionRateBp,
    ),
  };
}
