import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ClientCredibilityRepository } from './repositories/client-credibility.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { assessCredibility } from './credibility.calculator';
import { CredibilityTier, PlatformSettingKey } from '../../common/enums';
import { CredibilityResponse } from './dto/credibility.response';

/**
 * Keeps each client's credibility current, and answers the one question the
 * booking path asks: what floor does this person carry?
 *
 * Counts are recomputed from reservation history rather than incremented,
 * because the window is rolling — a strike from 91 days ago has to disappear
 * on its own, and a counter that only ever goes up cannot express that.
 */
@Injectable()
export class CredibilityService {
  private readonly logger = new Logger(CredibilityService.name);

  constructor(
    private readonly credibility: ClientCredibilityRepository,
    private readonly reservations: ReservationRepository,
    private readonly settings: PlatformSettingsService,
  ) {}

  /**
   * The client's personal deposit floor, in basis points. Zero when they have
   * no history worth penalising — the service and platform floors still apply
   * on top.
   *
   * Deliberately forgiving on failure: if this lookup breaks, a booking
   * should still be possible at the ordinary floor rather than blocked.
   */
  async getMinDepositBp(clientId: string): Promise<number> {
    const record = await this.credibility.findByClient(clientId);
    return record?.effectiveMinDepositBp ?? 0;
  }

  /**
   * Recompute from history. Called after every terminal outcome and by the
   * nightly sweep.
   */
  async recalculate(clientId: string, em?: EntityManager): Promise<void> {
    const snapshot = await this.settings.getSnapshot();
    const windowDays = snapshot[PlatformSettingKey.NO_SHOW_WINDOW_DAYS];
    const since = new Date(Date.now() - windowDays * 24 * 3_600_000);

    const counts = await this.reservations.countOutcomesForClient(
      clientId,
      since,
      em,
    );
    const outcome = assessCredibility({
      noShowCount: counts.noShow,
      lateCancelCount: counts.lateCancel,
      completedCount: counts.completed,
      strikesToMaxFloor:
        snapshot[PlatformSettingKey.NO_SHOW_STRIKES_TO_MAX_FLOOR],
    });

    await this.credibility.upsert(
      clientId,
      {
        tier: outcome.tier,
        noShowCount: counts.noShow,
        lateCancelCount: counts.lateCancel,
        completedCount: counts.completed,
        effectiveMinDepositBp: outcome.effectiveMinDepositBp,
      },
      em,
    );

    if (outcome.effectiveMinDepositBp > 0) {
      this.logger.log(
        `Client ${clientId} is now ${outcome.tier} (${counts.noShow} no-shows in ${windowDays} days); ` +
          `deposit floor raised to ${outcome.effectiveMinDepositBp}bp.`,
      );
    }
  }

  /**
   * A client's own record, for showing them.
   *
   * Reads the stored row rather than recomputing: the counts a client is
   * shown must be the counts they are CHARGED against, and a fresh
   * calculation here could differ from `effectiveMinDepositBp` between the
   * last terminal outcome and the next sweep. Being consistent with the
   * price beats being a few hours fresher.
   *
   * `restoresAt` is the one thing not in the row, because it is a fact about
   * when a strike happened rather than how many there are, and nothing else
   * has ever needed it.
   */
  async getOwnRecord(clientId: string): Promise<CredibilityResponse> {
    const snapshot = await this.settings.getSnapshot();
    const windowDays = snapshot[PlatformSettingKey.NO_SHOW_WINDOW_DAYS];
    const strikesToMaxFloor =
      snapshot[PlatformSettingKey.NO_SHOW_STRIKES_TO_MAX_FLOOR];
    const windowMs = windowDays * 24 * 3_600_000;

    const record = await this.credibility.findByClient(clientId);

    // No row is the ordinary state for anyone who has never had an outcome
    // recorded — a brand-new client, and a client who has only ever turned
    // up. Answered as the clean record it is, not as a 404: the question
    // "what is my standing" has an answer for everyone.
    if (!record) {
      return {
        tier: CredibilityTier.NEW,
        minDepositBp: 0,
        noShowCount: 0,
        lateCancelCount: 0,
        completedCount: 0,
        windowDays,
        strikesToMaxFloor,
        restoresAt: null,
      };
    }

    // Only look up the expiry when something is actually counting against
    // them. For the overwhelming majority of clients this saves the query
    // entirely, and a `restoresAt` on a clean record would be meaningless.
    const hasStrikes = record.noShowCount > 0 || record.lateCancelCount > 0;
    let restoresAt: string | null = null;
    if (hasStrikes) {
      const oldest = await this.reservations.findOldestStrikeAt(
        clientId,
        new Date(Date.now() - windowMs),
      );
      restoresAt = oldest
        ? new Date(oldest.getTime() + windowMs).toISOString()
        : null;
    }

    return {
      tier: record.tier,
      minDepositBp: record.effectiveMinDepositBp,
      noShowCount: record.noShowCount,
      lateCancelCount: record.lateCancelCount,
      completedCount: record.completedCount,
      windowDays,
      strikesToMaxFloor,
      restoresAt,
    };
  }

  /** Nightly sweep: ages strikes out of the window even without new activity. */
  async recalculateStale(limit = 200): Promise<number> {
    const stale = await this.credibility.findStale(limit);
    for (const record of stale) {
      await this.recalculate(record.clientId);
    }
    return stale.length;
  }
}
