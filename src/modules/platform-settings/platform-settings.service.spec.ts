import { PlatformSettingsService } from './platform-settings.service';
import { PlatformSettingKey } from '../../common/enums';
import {
  ALL_PLATFORM_SETTING_KEYS,
  PLATFORM_SETTING_DEFINITIONS,
} from './platform-setting-definitions';

function makeDeps() {
  const repository = {
    findCurrentAll: jest.fn().mockResolvedValue([]),
    findCurrent: jest.fn().mockResolvedValue(null),
    insert: jest.fn((data: Record<string, unknown>) =>
      Promise.resolve({
        id: 'setting-1',
        createdAt: new Date('2026-08-18T00:00:00Z'),
        note: null,
        ...data,
      }),
    ),
    listHistory: jest.fn().mockResolvedValue([[], 0]),
  };
  return { repository };
}

function makeService(
  deps: ReturnType<typeof makeDeps>,
): PlatformSettingsService {
  return new PlatformSettingsService(deps.repository as never);
}

/** A stored row as findCurrentAll returns it. */
function row(key: PlatformSettingKey, value: number) {
  return { key, value };
}

describe('PlatformSettingsService', () => {
  describe('getSnapshot', () => {
    it('falls back to the registered default for every key on an empty table', async () => {
      const deps = makeDeps();
      const snapshot = await makeService(deps).getSnapshot();

      expect(Object.keys(snapshot).sort()).toEqual(
        [...ALL_PLATFORM_SETTING_KEYS].sort(),
      );
      for (const key of ALL_PLATFORM_SETTING_KEYS) {
        expect(snapshot[key]).toBe(
          PLATFORM_SETTING_DEFINITIONS[key].defaultValue,
        );
      }
    });

    it('prefers a stored value over the default, per key', async () => {
      const deps = makeDeps();
      deps.repository.findCurrentAll.mockResolvedValue([
        row(PlatformSettingKey.GUARANTEE_FEE_RATE_BP, 450),
      ]);

      const snapshot = await makeService(deps).getSnapshot();

      expect(snapshot[PlatformSettingKey.GUARANTEE_FEE_RATE_BP]).toBe(450);
      // Untouched keys still resolve, so callers never see a hole.
      expect(snapshot[PlatformSettingKey.COMMISSION_RATE_BP]).toBe(1_000);
    });
  });

  describe('getValue', () => {
    it('returns the default when the key was never set', async () => {
      const deps = makeDeps();
      const value = await makeService(deps).getValue(
        PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP,
      );
      expect(value).toBe(3_000);
    });

    it('returns the stored value when one exists', async () => {
      const deps = makeDeps();
      deps.repository.findCurrent.mockResolvedValue({ value: 4_000 });
      const value = await makeService(deps).getValue(
        PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP,
      );
      expect(value).toBe(4_000);
    });
  });

  describe('setValue', () => {
    it('appends a row carrying the acting admin', async () => {
      const deps = makeDeps();
      const result = await makeService(deps).setValue({
        key: PlatformSettingKey.COMMISSION_RATE_BP,
        value: 1_200,
        adminId: 'admin-1',
        note: 'pilot pricing',
      });

      expect(deps.repository.insert).toHaveBeenCalledWith({
        key: PlatformSettingKey.COMMISSION_RATE_BP,
        value: 1_200,
        createdByAdminId: 'admin-1',
        note: 'pilot pricing',
      });
      expect(result).toMatchObject({ value: 1_200, unit: 'bp' });
    });

    it('rejects a value above the key’s maximum', async () => {
      const deps = makeDeps();
      // 30000bp = 300%: the extra-zero typo the range check exists to stop.
      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.GUARANTEE_FEE_RATE_BP,
          value: 30_000,
          adminId: 'admin-1',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_FEE_CONFIG' });
      expect(deps.repository.insert).not.toHaveBeenCalled();
    });

    it('rejects a value below the key’s minimum', async () => {
      const deps = makeDeps();
      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.NO_SHOW_WINDOW_DAYS,
          value: 0,
          adminId: 'admin-1',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_FEE_CONFIG' });
    });

    it('rejects a non-integer value', async () => {
      const deps = makeDeps();
      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.COMMISSION_RATE_BP,
          value: 1_000.5,
          adminId: 'admin-1',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_FEE_CONFIG' });
    });

    it('rejects a far window that is not strictly greater than the near window', async () => {
      const deps = makeDeps();
      deps.repository.findCurrentAll.mockResolvedValue([
        row(PlatformSettingKey.CANCEL_NEAR_HOURS, 24),
      ]);

      // Equal windows would leave the middle tier unreachable and make the
      // four-tier policy depend on comparison order.
      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.CANCEL_FAR_HOURS,
          value: 24,
          adminId: 'admin-1',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_FEE_CONFIG' });
      expect(deps.repository.insert).not.toHaveBeenCalled();
    });

    it('rejects raising the near window past the far window', async () => {
      const deps = makeDeps();
      deps.repository.findCurrentAll.mockResolvedValue([
        row(PlatformSettingKey.CANCEL_FAR_HOURS, 48),
      ]);

      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.CANCEL_NEAR_HOURS,
          value: 72,
          adminId: 'admin-1',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_FEE_CONFIG' });
    });

    it('rejects a deposit floor below the commission rate', async () => {
      const deps = makeDeps();
      deps.repository.findCurrentAll.mockResolvedValue([
        row(PlatformSettingKey.COMMISSION_RATE_BP, 1_000),
      ]);

      // A 5% floor against a 10% commission would let a minimum-deposit
      // booking owe more commission than its escrow holds.
      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP,
          value: 500,
          adminId: 'admin-1',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_FEE_CONFIG' });
    });

    it('rejects raising the commission rate above the deposit floor', async () => {
      const deps = makeDeps();
      deps.repository.findCurrentAll.mockResolvedValue([
        row(PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP, 3_000),
      ]);

      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.COMMISSION_RATE_BP,
          value: 4_000,
          adminId: 'admin-1',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_FEE_CONFIG' });
    });

    it('accepts a coherent window change', async () => {
      const deps = makeDeps();
      deps.repository.findCurrentAll.mockResolvedValue([
        row(PlatformSettingKey.CANCEL_NEAR_HOURS, 24),
      ]);

      await expect(
        makeService(deps).setValue({
          key: PlatformSettingKey.CANCEL_FAR_HOURS,
          value: 72,
          adminId: 'admin-1',
        }),
      ).resolves.toMatchObject({ value: 72 });
    });
  });

  describe('defaultRows', () => {
    it('covers every key exactly once, each within its own range', () => {
      const rows = PlatformSettingsService.defaultRows();
      expect(rows).toHaveLength(ALL_PLATFORM_SETTING_KEYS.length);

      for (const { key, value } of rows) {
        const definition = PLATFORM_SETTING_DEFINITIONS[key];
        expect(value).toBeGreaterThanOrEqual(definition.min);
        expect(value).toBeLessThanOrEqual(definition.max);
      }
    });

    it('ships defaults that satisfy every cross-key rule', () => {
      const byKey = new Map(
        PlatformSettingsService.defaultRows().map((r) => [r.key, r.value]),
      );
      expect(byKey.get(PlatformSettingKey.CANCEL_FAR_HOURS)).toBeGreaterThan(
        byKey.get(PlatformSettingKey.CANCEL_NEAR_HOURS) as number,
      );
      // 30% floor vs 10% commission — escrow always covers the commission.
      expect(
        byKey.get(PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP),
      ).toBeGreaterThanOrEqual(
        byKey.get(PlatformSettingKey.COMMISSION_RATE_BP) as number,
      );
    });
  });
});
