import { PlatformSettingKey } from '../../common/enums';
import { BASIS_POINTS_DENOMINATOR } from '../../common/utils/basis-points.util';

/**
 * The validation contract for every admin-tunable money knob: its default,
 * its allowed range, and a human description the admin UI renders.
 *
 * This registry exists so a bad value is rejected at the API edge rather than
 * discovered later as mispriced bookings. A typo that sets the guarantee fee
 * to 30000 basis points (300%) instead of 300 is a business-ending bug that
 * no amount of downstream care would catch — the range check is the only
 * place it can be stopped cheaply.
 *
 * Deliberately a plain const object, not a database table: these bounds are
 * engineering invariants about what the code can safely handle, not business
 * policy. Business policy is the VALUE, and that lives in `platform_settings`.
 */
export interface PlatformSettingDefinition {
  /** Seeded on a fresh database and used when no row exists yet. */
  readonly defaultValue: number;
  readonly min: number;
  readonly max: number;
  readonly unit: 'bp' | 'rial' | 'hours' | 'days' | 'count';
  readonly description: string;
}

export const PLATFORM_SETTING_DEFINITIONS: Readonly<
  Record<PlatformSettingKey, PlatformSettingDefinition>
> = {
  [PlatformSettingKey.GUARANTEE_FEE_RATE_BP]: {
    defaultValue: 300,
    min: 0,
    // 20% — far above any plausible policy, but a hard stop against a
    // fat-fingered extra zero turning 3% into 30%.
    max: 2_000,
    unit: 'bp',
    description: 'Client «ضمانت نوبت» fee as a share of the service price.',
  },
  [PlatformSettingKey.GUARANTEE_FEE_CAP_RIAL]: {
    defaultValue: 1_000_000,
    min: 0,
    max: 1_000_000_000,
    unit: 'rial',
    description: 'Maximum guarantee fee charged on a single booking.',
  },
  [PlatformSettingKey.COMMISSION_RATE_BP]: {
    defaultValue: 1_000,
    min: 0,
    max: 5_000,
    unit: 'bp',
    description: 'Provider commission on a first booking sourced by Vaghty.',
  },
  [PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP]: {
    defaultValue: 3_000,
    min: 0,
    max: BASIS_POINTS_DENOMINATOR,
    unit: 'bp',
    description: 'Absolute minimum deposit; no provider may set one lower.',
  },
  [PlatformSettingKey.CANCEL_FAR_HOURS]: {
    defaultValue: 48,
    min: 0,
    max: 720,
    unit: 'hours',
    description: 'Cancel before this and the client owes nothing.',
  },
  [PlatformSettingKey.CANCEL_NEAR_HOURS]: {
    defaultValue: 24,
    min: 0,
    max: 720,
    unit: 'hours',
    description: 'Inside this, the entire deposit floor is forfeit.',
  },
  [PlatformSettingKey.CANCEL_MID_PENALTY_BP]: {
    defaultValue: 5_000,
    min: 0,
    max: BASIS_POINTS_DENOMINATOR,
    unit: 'bp',
    description:
      'Share of the deposit floor forfeited between the two windows.',
  },
  [PlatformSettingKey.DISPUTE_WINDOW_HOURS]: {
    defaultValue: 24,
    min: 0,
    max: 720,
    unit: 'hours',
    description:
      'Escrow hold after the appointment before automatic settlement.',
  },
  [PlatformSettingKey.INSTANT_SETTLEMENT_FEE_BP]: {
    defaultValue: 150,
    min: 0,
    max: 2_000,
    unit: 'bp',
    description: 'Surcharge for bypassing the settlement batch window.',
  },
  [PlatformSettingKey.PROVIDER_COMPENSATION_RATE_BP]: {
    defaultValue: 1_000,
    min: 0,
    max: BASIS_POINTS_DENOMINATOR,
    unit: 'bp',
    description:
      'Goodwill credit on provider fault, debited from the provider.',
  },
  [PlatformSettingKey.NO_SHOW_WINDOW_DAYS]: {
    defaultValue: 90,
    min: 1,
    max: 3_650,
    unit: 'days',
    description: 'Rolling window over which client no-shows accumulate.',
  },
  [PlatformSettingKey.NO_SHOW_STRIKES_TO_MAX_FLOOR]: {
    defaultValue: 2,
    min: 1,
    max: 100,
    unit: 'count',
    description: 'No-shows in the window before the client faces a 100% floor.',
  },
};

/** Every key, in a stable order — used by the snapshot reader and the seed. */
export const ALL_PLATFORM_SETTING_KEYS = Object.keys(
  PLATFORM_SETTING_DEFINITIONS,
) as PlatformSettingKey[];
