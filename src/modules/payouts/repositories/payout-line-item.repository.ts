import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PayoutLineItem } from '../entities/payout-line-item.entity';

/**
 * The ONLY class allowed to touch TypeORM for the payout_line_items table.
 * Deliberately has no insert method of its own — line items are only ever
 * created through PayoutRepository.insertWithLineItems, so they can never
 * exist without their parent payout.
 */
@Injectable()
export class PayoutLineItemRepository {
  constructor(
    @InjectRepository(PayoutLineItem)
    private readonly repo: Repository<PayoutLineItem>,
  ) {}

  /** A reservation is paid out at most once, ever — enforced by the unique index on reservationId. */
  existsForReservation(reservationId: string): Promise<boolean> {
    return this.repo.existsBy({ reservationId });
  }

  listByPayout(payoutId: string): Promise<PayoutLineItem[]> {
    return this.repo.find({ where: { payoutId } });
  }
}
