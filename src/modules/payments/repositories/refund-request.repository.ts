import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Not, Repository } from 'typeorm';
import { RefundRequest } from '../entities/refund-request.entity';
import { RefundRequestStatus } from '../../../common/enums';

/** The ONLY class allowed to touch TypeORM for the refund_requests table. */
@Injectable()
export class RefundRequestRepository {
  constructor(
    @InjectRepository(RefundRequest)
    private readonly repo: Repository<RefundRequest>,
  ) {}

  private scoped(em?: EntityManager): Repository<RefundRequest> {
    return em ? em.getRepository(RefundRequest) : this.repo;
  }

  findById(id: string, em?: EntityManager): Promise<RefundRequest | null> {
    return this.scoped(em).findOne({ where: { id } });
  }

  /**
   * Everything already refunded against a payment, so a second request
   * cannot take the total past what was captured.
   */
  async sumRefundedForPayment(paymentId: string): Promise<number> {
    const rows = (await this.repo
      .createQueryBuilder('r')
      .select('COALESCE(SUM(r.amount_rial), 0)', 'total')
      .where('r.payment_id = :paymentId', { paymentId })
      .andWhere('r.status != :failed', { failed: RefundRequestStatus.FAILED })
      .getRawOne()) as { total: string };
    return Number(rows.total);
  }

  insert(
    data: {
      paymentId: string;
      clientId: string;
      amountRial: number;
      requestedByAdminId: string;
      reason?: string | null;
    },
    em?: EntityManager,
  ): Promise<RefundRequest> {
    const repo = this.scoped(em);
    return repo.save(repo.create({ ...data, reason: data.reason ?? null }));
  }

  async update(
    id: string,
    patch: Partial<
      Pick<RefundRequest, 'status' | 'gatewayRefundId' | 'wageRial'>
    >,
    em?: EntityManager,
  ): Promise<void> {
    await this.scoped(em).update({ id }, patch);
  }

  /** In-flight refunds the poller still needs to resolve. */
  findPending(limit: number): Promise<RefundRequest[]> {
    return this.repo.find({
      where: {
        status: RefundRequestStatus.PENDING,
        gatewayRefundId: Not(IsNull()),
      },
      take: limit,
    });
  }
}
