import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ClientCredibilityRepository } from './repositories/client-credibility.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { assessCredibility } from './credibility.calculator';
import { PlatformSettingKey } from '../../common/enums';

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

  /** Nightly sweep: ages strikes out of the window even without new activity. */
  async recalculateStale(limit = 200): Promise<number> {
    const stale = await this.credibility.findStale(limit);
    for (const record of stale) {
      await this.recalculate(record.clientId);
    }
    return stale.length;
  }
}
