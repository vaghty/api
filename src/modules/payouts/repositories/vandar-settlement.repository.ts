import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import { VandarSettlement } from '../entities/vandar-settlement.entity';
import { VandarSettlementStatus } from '../../../common/enums';

/** The ONLY class allowed to touch TypeORM for the vandar_settlements table. */
@Injectable()
export class VandarSettlementRepository {
  constructor(
    @InjectRepository(VandarSettlement)
    private readonly repo: Repository<VandarSettlement>,
  ) {}

  private scoped(em?: EntityManager): Repository<VandarSettlement> {
    return em ? em.getRepository(VandarSettlement) : this.repo;
  }

  findByTrackId(
    trackId: string,
    em?: EntityManager,
  ): Promise<VandarSettlement | null> {
    return this.scoped(em).findOne({ where: { trackId } });
  }

  findByPayoutId(
    payoutId: string,
    em?: EntityManager,
  ): Promise<VandarSettlement | null> {
    return this.scoped(em).findOne({ where: { payoutId } });
  }

  insert(
    data: {
      payoutId: string;
      trackId: string;
      amountRial: number;
      isInstant: boolean;
    },
    em?: EntityManager,
  ): Promise<VandarSettlement> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  async update(
    id: string,
    patch: Partial<
      Pick<
        VandarSettlement,
        | 'gatewaySettlementId'
        | 'status'
        | 'wageRial'
        | 'receiptUrl'
        | 'lastPolledAt'
        | 'reconciledAt'
      >
    >,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update({ id }, patch);
  }

  /**
   * Settlements still in flight, oldest poll first.
   *
   * Vandar batches non-instant transfers to banks every 30 minutes, so this
   * is genuinely a "check back later" list rather than something that should
   * resolve on the first tick.
   */
  findAwaitingPoll(limit: number): Promise<VandarSettlement[]> {
    return this.repo.find({
      where: { status: VandarSettlementStatus.PENDING },
      order: { lastPolledAt: { direction: 'ASC', nulls: 'FIRST' } },
      take: limit,
    });
  }

  /** Terminal but not yet reflected in the ledger — the reconciler's work list. */
  findUnreconciled(limit: number): Promise<VandarSettlement[]> {
    return this.repo.find({
      where: {
        status: In([
          VandarSettlementStatus.DONE,
          VandarSettlementStatus.RETURNED,
          VandarSettlementStatus.CANCELED,
        ]),
        reconciledAt: IsNull(),
      },
      take: limit,
    });
  }
}
