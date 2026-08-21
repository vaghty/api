import { ApiProperty } from '@nestjs/swagger';
import { PlatformSettingKey } from '../../../common/enums';
import { PlatformSettingsSnapshot } from '../../platform-settings/platform-settings.service';

/**
 * Platform capabilities and money policy a booking page must know before it
 * renders. Read by both frontends at boot.
 *
 * Exists so the frontends never hardcode policy. "Payments are off" is a
 * temporary state, and a client build that assumed it would keep refusing paid
 * bookings for as long as it stayed in someone's cache; the same is true of
 * every rate below. Reading them from the server means an admin changing the
 * guarantee-fee rate takes effect without a release.
 *
 * WHY THIS SHAPE CHANGED (Day 1, D1-T08)
 * --------------------------------------
 * This endpoint previously returned `bookingFeeRial` read straight from
 * `ConfigService` — the Generation-2 flat-fee model, which no longer exists.
 * Meanwhile the database had carried the Generation-3 deposit columns since
 * F0–F12. The contract was two generations behind the data model, which is
 * why neither frontend could render a deposit, a guarantee fee, a remainder,
 * or a priced cancellation.
 *
 * Everything here now comes from `platform_settings` via
 * `PlatformSettingsService.getSnapshot()` — the same source the pricing
 * calculators read, so a client can never be quoted a rate the server would
 * not honour.
 *
 * Deliberately exposes NOTHING about commission. The 10% first-booking
 * commission is a provider↔platform fact; putting it on an unauthenticated
 * response invites a "why am I being charged 10%" support conversation about
 * money the client never pays.
 */
export class PublicConfigResponse {
  @ApiProperty({
    description:
      'When false, only zero-price services can be booked; anything with a ' +
      'total above zero is refused with PAYMENTS_DISABLED.',
  })
  paymentsEnabled: boolean;

  @ApiProperty({
    example: 'IRR',
    description:
      'The unit every *Rial field on every endpoint is denominated in. ' +
      'Stated explicitly so a client never has to infer it — the ÷10 to ' +
      'Toman is a presentation concern that belongs in one place per app.',
  })
  currency: 'IRR';

  @ApiProperty({
    example: 3000,
    description:
      'Absolute platform minimum deposit, in basis points (3000 = 30%). A ' +
      "provider's per-service floor may be higher, never lower.",
  })
  minDepositFloorBp: number;

  @ApiProperty({
    example: 300,
    description:
      '«ضمانت نوبت» — the client guarantee fee, in basis points of the ' +
      'service price (300 = 3%). Always rendered as its own labelled line, ' +
      'never folded into a service price.',
  })
  guaranteeFeeRateBp: number;

  @ApiProperty({
    example: 1_000_000,
    description:
      'Hard cap on the guarantee fee for a single booking, in Rial. Below ' +
      'roughly 3.33M Toman of service the rate applies untouched; above it, ' +
      'this bites.',
  })
  guaranteeFeeCapRial: number;

  @ApiProperty({
    example: 48,
    description:
      'Cancel more than this many hours before the start and the client ' +
      'owes nothing; the guarantee fee is refunded too.',
  })
  cancelFarHours: number;

  @ApiProperty({
    example: 24,
    description:
      'Inside this many hours, the entire deposit floor is forfeit. Note ' +
      'that cancellation is never BLOCKED — the tier decides the price. A ' +
      'UI must render a priced confirmation, not a disabled button.',
  })
  cancelNearHours: number;

  @ApiProperty({
    example: 5000,
    description:
      'Share of the deposit FLOOR forfeited between the two windows, in ' +
      'basis points (5000 = 50%). Computed on the floor, never on what the ' +
      'client actually deposited, so paying more is never punished.',
  })
  cancelMidPenaltyBp: number;

  @ApiProperty({
    example: 24,
    description:
      'Hours escrow is held after the appointment before it settles ' +
      'automatically. A dispute opened inside this window cancels the ' +
      'release.',
  })
  disputeWindowHours: number;

  @ApiProperty({
    deprecated: true,
    example: 0,
    description:
      'DEPRECATED — the Generation-2 flat platform fee, which no longer ' +
      'exists. Always 0. Retained for one release so a stale cached frontend ' +
      'bundle still parses this response; read guaranteeFeeRateBp instead. ' +
      'Remove once both apps have shipped a build that no longer reads it.',
  })
  bookingFeeRial: number;

  static build(
    paymentsEnabled: boolean,
    snapshot: PlatformSettingsSnapshot,
  ): PublicConfigResponse {
    return {
      paymentsEnabled,
      currency: 'IRR',
      minDepositFloorBp: snapshot[PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP],
      guaranteeFeeRateBp: snapshot[PlatformSettingKey.GUARANTEE_FEE_RATE_BP],
      guaranteeFeeCapRial: snapshot[PlatformSettingKey.GUARANTEE_FEE_CAP_RIAL],
      cancelFarHours: snapshot[PlatformSettingKey.CANCEL_FAR_HOURS],
      cancelNearHours: snapshot[PlatformSettingKey.CANCEL_NEAR_HOURS],
      cancelMidPenaltyBp: snapshot[PlatformSettingKey.CANCEL_MID_PENALTY_BP],
      disputeWindowHours: snapshot[PlatformSettingKey.DISPUTE_WINDOW_HOURS],
      // Zero, not the old ConfigService value: a stale bundle that still
      // renders this line should show nothing rather than a fee that is no
      // longer charged.
      bookingFeeRial: 0,
    };
  }
}
