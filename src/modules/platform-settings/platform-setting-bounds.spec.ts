import { effectiveBounds } from './platform-setting-bounds';
import {
  ALL_PLATFORM_SETTING_KEYS,
  PLATFORM_SETTING_DEFINITIONS,
} from './platform-setting-definitions';
import { PlatformSettingKey } from '../../common/enums';
import type { PlatformSettingsSnapshot } from './platform-settings.service';

function snapshotOf(
  overrides: Partial<Record<PlatformSettingKey, number>> = {},
): PlatformSettingsSnapshot {
  const snapshot = {} as Record<PlatformSettingKey, number>;
  for (const key of ALL_PLATFORM_SETTING_KEYS) {
    snapshot[key] = PLATFORM_SETTING_DEFINITIONS[key].defaultValue;
  }
  return { ...snapshot, ...overrides };
}

describe('effectiveBounds', () => {
  it('leaves an independent knob at its registered range', () => {
    const bounds = effectiveBounds(snapshotOf());
    const definition =
      PLATFORM_SETTING_DEFINITIONS[PlatformSettingKey.GUARANTEE_FEE_RATE_BP];

    expect(bounds[PlatformSettingKey.GUARANTEE_FEE_RATE_BP]).toEqual({
      min: definition.min,
      max: definition.max,
    });
  });

  it('returns a bound for every key, so the UI never has to fall back', () => {
    const bounds = effectiveBounds(snapshotOf());

    for (const key of ALL_PLATFORM_SETTING_KEYS) {
      expect(bounds[key].min).toBeLessThanOrEqual(bounds[key].max);
    }
  });

  it('raises the far window above the near one, and caps near below far', () => {
    const bounds = effectiveBounds(
      snapshotOf({
        [PlatformSettingKey.CANCEL_NEAR_HOURS]: 24,
        [PlatformSettingKey.CANCEL_FAR_HOURS]: 48,
      }),
    );

    expect(bounds[PlatformSettingKey.CANCEL_FAR_HOURS].min).toBe(25);
    expect(bounds[PlatformSettingKey.CANCEL_NEAR_HOURS].max).toBe(47);
  });

  it('narrows both halves of the floor/commission pair', () => {
    const bounds = effectiveBounds(
      snapshotOf({
        [PlatformSettingKey.COMMISSION_RATE_BP]: 1_000,
        [PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP]: 3_000,
      }),
    );

    // A floor may not drop below the commission it has to cover…
    expect(bounds[PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP].min).toBe(1_000);
    // …and the commission may not be raised past the floor, which is the half
    // the server's own exception never names.
    expect(bounds[PlatformSettingKey.COMMISSION_RATE_BP].max).toBe(3_000);
  });

  it('never produces min > max when a partner sits at its own ceiling', () => {
    // near = 720 is legal on its own and would demand far = 721, which the
    // registry forbids. The field pins to its ceiling rather than becoming
    // impossible to type into.
    const near = PLATFORM_SETTING_DEFINITIONS[
      PlatformSettingKey.CANCEL_NEAR_HOURS
    ].max;
    const bounds = effectiveBounds(
      snapshotOf({ [PlatformSettingKey.CANCEL_NEAR_HOURS]: near }),
    );

    const far = bounds[PlatformSettingKey.CANCEL_FAR_HOURS];
    expect(far.min).toBe(far.max);
    expect(far.min).toBe(
      PLATFORM_SETTING_DEFINITIONS[PlatformSettingKey.CANCEL_FAR_HOURS].max,
    );
  });

  it('never produces max < min when a partner sits at its own floor', () => {
    const bounds = effectiveBounds(
      snapshotOf({ [PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP]: 0 }),
    );

    const commission = bounds[PlatformSettingKey.COMMISSION_RATE_BP];
    expect(commission.max).toBe(commission.min);
  });
});
