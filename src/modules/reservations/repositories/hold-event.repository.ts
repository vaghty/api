import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HoldEvent } from '../entities/hold-event.entity';

type HoldEventInsertData = Pick<
  HoldEvent,
  'providerId' | 'reservationId' | 'slotStart'
>;

/**
 * The ONLY class allowed to touch TypeORM for the hold_events table. No
 * transactional `em` threading here on purpose: this is pure instrumentation
 * (see the entity's own header) — losing a hold-event row to an unrelated
 * transaction rollback would be a real bug (it should log regardless of
 * whether the hold itself ultimately succeeds), so both writes below are
 * deliberately their own, separate, best-effort statements.
 */
@Injectable()
export class HoldEventRepository {
  constructor(
    @InjectRepository(HoldEvent)
    private readonly repo: Repository<HoldEvent>,
  ) {}

  insert(data: HoldEventInsertData): Promise<HoldEvent> {
    return this.repo.save(this.repo.create(data));
  }

  /** Called by HoldExpiryProcessor only when a hold expires WITHOUT a completed payment. A no-op (0 rows) if no event was ever logged for this reservation — never throws. */
  async markExpiredUnpaid(reservationId: string): Promise<void> {
    await this.repo.update({ reservationId }, { expiredUnpaid: true });
  }
}
