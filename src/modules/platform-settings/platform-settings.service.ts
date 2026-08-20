import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { PlatformSettingRepository } from './repositories/platform-setting.repository';
import {
  ALL_PLATFORM_SETTING_KEYS,
  PLATFORM_SETTING_DEFINITIONS,
} from './platform-setting-definitions';
import { PlatformSetting } from './entities/platform-setting.entity';
import { PlatformSettingKey } from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';
import { Paginated } from '../../common/dto/paginated.response';
import { PlatformSettingResponse } from './dto/platform-setting.response';

/**
 * Every current money knob, resolved in one read. This exact object is what
 * ReservationsService snapshots onto a reservation at hold time, which is why
 * it is a flat `Record` of primitives rather than entities — it has to be
 * cheap to copy and impossible to accidentally mutate through a relation.
 */
export type PlatformSettingsSnapshot = Readonly<
  Record<PlatformSettingKey, number>
>;

/**
 * The single reader and writer of platform money settings.
 *
 * Two invariants it exists to protect:
 *
 * 1. **A value outside its registered range never reaches the database.** An
 *    extra zero on the guarantee-fee rate is a business-ending mistake, and
 *    this is the cheapest place to stop it.
 * 2. **The cancellation windows stay ordered.** `CANCEL_FAR_HOURS` must stay
 *    strictly greater than `CANCEL_NEAR_HOURS`, otherwise the four-tier
 *    policy collapses into an unreachable middle tier and clients get priced
 *    by whichever comparison happens to run first. Range checks alone cannot
 *    catch this, so the check runs against the snapshot the write WOULD
 *    produce, not against the value in isolation.
 *
 * Deliberately not cached. Reading twelve rows through one indexed
 * `DISTINCT ON` is negligible next to the availability maths and Redis lock
 * already on the hold path, and an in-memory cache would let two app
 * instances price bookings differently for the length of its TTL. Money rules
 * are the wrong place to trade correctness for a microsecond.
 */
@Injectable()
export class PlatformSettingsService {
  private readonly logger = new Logger(PlatformSettingsService.name);

  constructor(private readonly repository: PlatformSettingRepository) {}

  /**
   * Current value of every key, falling back to the registered default for
   * any key never explicitly set. Callers therefore never handle `null` — a
   * missing row means "nobody has changed it", not "unknown".
   */
  async getSnapshot(em?: EntityManager): Promise<PlatformSettingsSnapshot> {
    const rows = await this.repository.findCurrentAll(em);
    const byKey = new Map(rows.map((row) => [row.key, row.value]));

    const snapshot = {} as Record<PlatformSettingKey, number>;
    for (const key of ALL_PLATFORM_SETTING_KEYS) {
      snapshot[key] =
        byKey.get(key) ?? PLATFORM_SETTING_DEFINITIONS[key].defaultValue;
    }
    return snapshot;
  }

  /** One key's current value, or its registered default. */
  async getValue(key: PlatformSettingKey, em?: EntityManager): Promise<number> {
    const row = await this.repository.findCurrent(key, em);
    return row?.value ?? PLATFORM_SETTING_DEFINITIONS[key].defaultValue;
  }

  /**
   * Record a new value for one key. Append-only: this INSERTs, never updates,
   * so the previous value stays readable in the history.
   */
  async setValue(input: {
    key: PlatformSettingKey;
    value: number;
    adminId: string;
    note?: string;
  }): Promise<PlatformSettingResponse> {
    this.assertWithinRange(input.key, input.value);

    const next = { ...(await this.getSnapshot()), [input.key]: input.value };
    this.assertCoherent(next);

    const saved = await this.repository.insert({
      key: input.key,
      value: input.value,
      createdByAdminId: input.adminId,
      note: input.note ?? null,
    });

    // Money-rule changes are rare and consequential; log them at info so the
    // application log alone can answer "when did the fee change, and to what".
    this.logger.log(
      `Platform setting ${input.key} set to ${input.value} by admin ${input.adminId}`,
    );
    return PlatformSettingResponse.fromEntity(saved);
  }

  async listHistory(
    key: PlatformSettingKey | undefined,
    page: number,
    limit: number,
  ): Promise<Paginated<PlatformSettingResponse>> {
    const [rows, total] = await this.repository.listHistory(key, page, limit);
    return Paginated.of(
      rows.map((row) => PlatformSettingResponse.fromEntity(row)),
      total,
      { page, limit },
    );
  }

  private assertWithinRange(key: PlatformSettingKey, value: number): void {
    const definition = PLATFORM_SETTING_DEFINITIONS[key];
    if (
      !Number.isInteger(value) ||
      value < definition.min ||
      value > definition.max
    ) {
      throw new DomainException('INVALID_FEE_CONFIG', {
        key,
        min: definition.min,
        max: definition.max,
      });
    }
  }

  /** Cross-key rules that no single-value range check can express. */
  private assertCoherent(snapshot: PlatformSettingsSnapshot): void {
    const far = snapshot[PlatformSettingKey.CANCEL_FAR_HOURS];
    const near = snapshot[PlatformSettingKey.CANCEL_NEAR_HOURS];
    if (far <= near) {
      throw new DomainException('INVALID_FEE_CONFIG', {
        key: PlatformSettingKey.CANCEL_FAR_HOURS,
        min: near + 1,
        max: PLATFORM_SETTING_DEFINITIONS[PlatformSettingKey.CANCEL_FAR_HOURS]
          .max,
      });
    }

    // Escrow must always be able to cover the commission taken out of it.
    // Commission is charged on the full service price but is paid from what
    // the client actually deposited, so a floor below the commission rate
    // would let a minimum-deposit booking owe more commission than it holds —
    // the settlement would silently under-charge (the calculator clamps) and
    // the provider would be paid nothing. Keeping floor >= commission makes
    // that state unreachable rather than merely handled.
    const floor = snapshot[PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP];
    const commission = snapshot[PlatformSettingKey.COMMISSION_RATE_BP];
    if (floor < commission) {
      throw new DomainException('INVALID_FEE_CONFIG', {
        key: PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP,
        min: commission,
        max: PLATFORM_SETTING_DEFINITIONS[
          PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP
        ].max,
      });
    }
  }

  /** Exposed for the admin UI so it can render each knob's unit and bounds. */
  getDefinitions(): typeof PLATFORM_SETTING_DEFINITIONS {
    return PLATFORM_SETTING_DEFINITIONS;
  }

  /** Convenience for the seed: the full default set as insertable rows. */
  static defaultRows(): Array<{ key: PlatformSettingKey; value: number }> {
    return ALL_PLATFORM_SETTING_KEYS.map((key) => ({
      key,
      value: PLATFORM_SETTING_DEFINITIONS[key].defaultValue,
    }));
  }
}

/** Re-exported so callers can type a snapshot without importing the entity. */
export type { PlatformSetting };
