import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Reservation } from '../entities/reservation.entity';
import { RemainderStatus } from '../../../common/enums';

/**
 * The Generation-3 money block, shared by every reservation response.
 *
 * WHY THIS EXISTS
 * ---------------
 * The `reservations` table has carried `deposit_rial`, `deposit_floor_bp`,
 * `guarantee_fee_rial`, `remainder_rial`, `commission_rate_bp` and
 * `commission_applies` — with CHECK constraints — since F0–F12. None of it was
 * ever exposed on an HTTP response, so the data model was Generation 3 while
 * the contract both frontends coded against was Generation 2. Neither app
 * could render a deposit, a guarantee fee, a remainder, or a priced
 * cancellation, because the API never said them out loud.
 *
 * Every value here is a SNAPSHOT taken at hold time, not a live read of
 * platform settings. An admin who changes the guarantee-fee rate tomorrow must
 * not silently rewrite what a client already agreed to today — which is why
 * `cancelFarHours`/`cancelNearHours`/`cancelMidPenaltyBp` are columns on the
 * reservation rather than a second lookup.
 *
 * ROLE SPLIT — read this before adding a field
 * --------------------------------------------
 * `ReservationMoneyResponse` is client-safe. `ProviderReservationMoneyResponse`
 * extends it with the provider↔platform facts.
 *
 * Commission is deliberately NOT client-visible. The 10% first-booking
 * commission is money the provider owes the platform out of escrow; the client
 * never pays it and never sees it on their own receipt. Putting it on a client
 * response invites a "why am I being charged 10%" support conversation about a
 * charge that does not exist.
 */
export class CancellationPolicySnapshot {
  @ApiProperty({
    example: 48,
    description:
      'Cancel more than this many hours before the start and the client owes ' +
      'nothing; the guarantee fee is refunded too.',
  })
  farHours: number;

  @ApiProperty({
    example: 24,
    description:
      'Inside this many hours, the entire deposit floor is forfeit. ' +
      'Cancellation is never BLOCKED — the tier decides the price, so a UI ' +
      'must render a priced confirmation rather than a disabled button.',
  })
  nearHours: number;

  @ApiProperty({
    example: 5000,
    description:
      'Share of the deposit FLOOR forfeited between the two windows, in basis ' +
      'points. Computed on the floor, never on what the client actually ' +
      'deposited, so choosing to pay more is never punished.',
  })
  midPenaltyBp: number;

  @ApiProperty({
    example: 24,
    description:
      'Hours escrow is held after the appointment before it settles ' +
      'automatically. A dispute opened inside this window cancels the release.',
  })
  disputeWindowHours: number;
}

export class ReservationMoneyResponse {
  @ApiProperty({
    example: 5_000_000,
    description: 'Full service price in Rial — the sum of the line items.',
  })
  totalPriceRial: number;

  @ApiProperty({
    example: 3000,
    description:
      'The effective deposit floor for this booking, in basis points, ' +
      'snapshotted at hold time. Already accounts for the platform minimum, ' +
      "the service's own floor, and the client's credibility tier.",
  })
  depositFloorBp: number;

  @ApiProperty({
    example: 1_500_000,
    description: 'What the client chose to deposit, in Rial.',
  })
  depositRial: number;

  @ApiProperty({
    example: 150_000,
    description:
      '«ضمانت نوبت» in Rial. Always rendered as its own labelled line, never ' +
      'folded into a service price.',
  })
  guaranteeFeeRial: number;

  @ApiProperty({
    example: 1_650_000,
    description:
      'depositRial + guaranteeFeeRial — the amount actually charged at ' +
      'checkout. This is NOT totalPriceRial, and a booking UI that shows the ' +
      'service price as the payable amount is wrong.',
  })
  payableNowRial: number;

  @ApiProperty({
    example: 0,
    description:
      "How much of payableNowRial was taken from the client's in-app credit " +
      'rather than the gateway. Zero for an ordinary card booking.\n\n' +
      'When it equals payableNowRial the booking was confirmed on creation ' +
      'with no gateway hop at all — `POST /reservations` returns ' +
      "`status: 'confirmed'` and there is nothing to redirect to. A client " +
      'asking to pay from credit with too small a balance gets zero here and ' +
      'the normal card flow, so read this rather than assuming the request ' +
      'was honoured.',
  })
  walletAppliedRial: number;

  @ApiProperty({
    example: 3_500_000,
    description: 'Still owed at the salon: totalPriceRial − depositRial.',
  })
  remainderRial: number;

  @ApiProperty({
    enum: RemainderStatus,
    example: RemainderStatus.NOT_DUE,
    description: 'Whether the remainder is due, requested, paid, or waived.',
  })
  remainderStatus: RemainderStatus;

  @ApiProperty({ type: CancellationPolicySnapshot })
  cancellationPolicy: CancellationPolicySnapshot;

  static fromEntity(reservation: Reservation): ReservationMoneyResponse {
    return {
      totalPriceRial: reservation.totalPriceRial,
      depositFloorBp: reservation.depositFloorBp,
      depositRial: reservation.depositRial,
      guaranteeFeeRial: reservation.guaranteeFeeRial,
      // Derived rather than stored: there is no `payable_now_rial` column, and
      // adding one would be a third place the same number could drift.
      payableNowRial: reservation.depositRial + reservation.guaranteeFeeRial,
      walletAppliedRial: reservation.walletAppliedRial,
      remainderRial: reservation.remainderRial,
      remainderStatus: reservation.remainderStatus,
      cancellationPolicy: {
        farHours: reservation.cancelFarHours,
        nearHours: reservation.cancelNearHours,
        midPenaltyBp: reservation.cancelMidPenaltyBp,
        disputeWindowHours: reservation.disputeWindowHours,
      },
    };
  }
}

/** The money block as a PROVIDER sees it — adds the platform-side facts. */
export class ProviderReservationMoneyResponse extends ReservationMoneyResponse {
  @ApiProperty({
    example: true,
    description:
      'Whether Vaghty takes commission on this booking. True only for a ' +
      "client's FIRST booking with this provider AND only when Vaghty sourced " +
      'them — a provider-registered known client or a 0% deeplink booking is ' +
      'always false.',
  })
  commissionApplies: boolean;

  @ApiProperty({
    example: 1000,
    description:
      'Commission rate in basis points, snapshotted at hold time. Zero when ' +
      'commissionApplies is false.',
  })
  commissionRateBp: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 4_500_000,
    description:
      "The provider's settled share in Rial. Null until settlement runs — " +
      'which is what "pending, not yet paid out" means on the earnings screen.',
  })
  settlementProviderPayableRial: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 500_000,
    description:
      "The platform's take at settlement in Rial. Null until settlement runs.",
  })
  settlementPlatformFeeRial: number | null;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When escrow was released and the books were closed.',
  })
  settlementSettledAt: Date | null;

  @ApiProperty({
    example: 1000,
    description:
      'Goodwill credit issued to the client on PROVIDER fault, in basis ' +
      'points of the service price, snapshotted at hold time. Charged to the ' +
      'provider — which is why provider wallets are allowed to go negative.\n' +
      '\n' +
      'Exposed so the cancel confirmation can state what cancelling actually ' +
      'costs. A provider cancelling inside the window refunds the client in ' +
      'full INCLUDING the guarantee fee and is then debited this much on top; ' +
      'a dialog that says only "are you sure?" is asking them to agree to a ' +
      'charge nobody has named.',
  })
  providerCompensationRateBp: number;

  static fromEntity(
    reservation: Reservation,
  ): ProviderReservationMoneyResponse {
    return {
      ...ReservationMoneyResponse.fromEntity(reservation),
      commissionApplies: reservation.commissionApplies,
      commissionRateBp: reservation.commissionRateBp,
      settlementProviderPayableRial:
        reservation.settlementProviderPayableRial ?? null,
      settlementPlatformFeeRial: reservation.settlementPlatformFeeRial ?? null,
      settlementSettledAt: reservation.settlementSettledAt ?? null,
      providerCompensationRateBp: reservation.providerCompensationRateBp,
    };
  }
}
