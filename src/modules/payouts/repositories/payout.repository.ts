import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Payout } from '../entities/payout.entity';
import { PayoutLineItem } from '../entities/payout-line-item.entity';
import { PayoutStatus } from '../../../common/enums';

type PayoutInsertData = Pick<
  Payout,
  'providerId' | 'periodStart' | 'periodEnd'
>;
type PayoutLineInsertData = Pick<
  PayoutLineItem,
  'reservationId' | 'amountRial'
>;

/**
 * The ONLY class allowed to touch TypeORM for the payouts table. V1 moves
 * money outside this system (manual bank transfer) — this repository only
 * records that it happened, never triggers a transfer itself.
 */
@Injectable()
export class PayoutRepository {
  constructor(
    @InjectRepository(Payout) private readonly repo: Repository<Payout>,
  ) {}

  private scoped(em?: EntityManager): Repository<Payout> {
    return em ? em.getRepository(Payout) : this.repo;
  }

  findByIdWithLineItems(id: string): Promise<Payout | null> {
    return this.repo.findOne({ where: { id }, relations: { lineItems: true } });
  }

  /** Idempotency check before running the aggregation for a (provider, period) pair a second time. */
  findByProviderAndPeriod(
    providerId: string,
    periodStart: string,
    periodEnd: string,
  ): Promise<Payout | null> {
    return this.repo.findOne({ where: { providerId, periodStart, periodEnd } });
  }

  listByProviderPaged(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<[Payout[], number]> {
    return this.repo.findAndCount({
      where: { providerId },
      relations: { lineItems: true },
      order: { periodStart: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /**
   * Admin preview of a period's payouts, optionally filtered by status.
   * Eager-loads each line item's reservation (not just its id) so the admin
   * can see WHICH visit and WHEN, not just an amount — the one place this
   * repository loads two levels deep, since it's also the only caller that
   * needs it.
   */
  listByPeriod(
    periodStart: string,
    periodEnd: string,
    status?: PayoutStatus,
  ): Promise<Payout[]> {
    return this.repo.find({
      where: { periodStart, periodEnd, ...(status ? { status } : {}) },
      relations: { lineItems: { reservation: true } },
    });
  }

  /**
   * `em` REQUIRED — one transaction inserts the Payout row AND its
   * PayoutLineItem rows. totalAmountRial is computed HERE from the items,
   * never trusted from the caller, so it can never drift from what the line
   * items actually add up to.
   */
  async insertWithLineItems(
    data: PayoutInsertData,
    items: PayoutLineInsertData[],
    em: EntityManager,
  ): Promise<Payout> {
    const payoutRepo = em.getRepository(Payout);
    const lineItemRepo = em.getRepository(PayoutLineItem);

    const totalAmountRial = items.reduce(
      (sum, item) => sum + item.amountRial,
      0,
    );
    const payout = await payoutRepo.save(
      payoutRepo.create({
        ...data,
        totalAmountRial,
        status: PayoutStatus.PENDING,
      }),
    );
    const lineItems = await lineItemRepo.save(
      lineItemRepo.create(
        items.map((item) => ({ ...item, payoutId: payout.id })),
      ),
    );
    payout.lineItems = lineItems;
    return payout;
  }

  /** Sets status=PAID, paidAt=now. No-op (returns the unchanged row) if already paid — a retried admin action must never overwrite the original paidAt. */
  async markPaid(id: string, em?: EntityManager): Promise<Payout> {
    const repo = this.scoped(em);
    const payout = await repo.findOneOrFail({ where: { id } });
    if (payout.status === PayoutStatus.PAID) {
      return payout;
    }
    await repo.update(
      { id },
      { status: PayoutStatus.PAID, paidAt: new Date() },
    );
    return repo.findOneOrFail({ where: { id } });
  }
}
