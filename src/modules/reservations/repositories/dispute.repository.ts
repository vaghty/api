import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Dispute } from '../entities/dispute.entity';
import { DisputeResolution, DisputeStatus } from '../../../common/enums';

type DisputeInsertData = Pick<
  Dispute,
  'reservationId' | 'raisedByClientId' | 'reason'
>;

/**
 * The ONLY class allowed to touch TypeORM for the disputes table. The
 * unique index on reservationId is the DB-level backstop behind the
 * service's DISPUTE_ALREADY_EXISTS check — `insert` can still throw 23505 if
 * two requests race past that check simultaneously.
 */
@Injectable()
export class DisputeRepository {
  constructor(
    @InjectRepository(Dispute) private readonly repo: Repository<Dispute>,
  ) {}

  private scoped(em?: EntityManager): Repository<Dispute> {
    return em ? em.getRepository(Dispute) : this.repo;
  }

  findByReservationId(reservationId: string): Promise<Dispute | null> {
    return this.repo.findOne({ where: { reservationId } });
  }

  insert(data: DisputeInsertData, em?: EntityManager): Promise<Dispute> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /**
   * relations: reservation -> provider/client/payment, plus raisedByClient
   * — the admin dispute queue needs full context in one query, not N+1.
   * Ordered oldest-open-first (FIFO), matching how a human admin should
   * actually work the queue.
   */
  listOpenPaged(page: number, limit: number): Promise<[Dispute[], number]> {
    return this.repo.findAndCount({
      where: { status: DisputeStatus.OPEN },
      relations: {
        reservation: { provider: true, client: true, payment: true },
        raisedByClient: true,
      },
      order: { createdAt: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /**
   * Sets status=RESOLVED + resolution + resolvedByAdminId + resolvedAt. Does
   * NOT touch the underlying reservation's status — a dispute records WHO
   * was right, not a new attendance fact (the reservation stays
   * no_show_client either way; see the payouts aggregation query for how
   * `upheld` vs `overturned` changes what happens next).
   */
  async resolve(
    id: string,
    resolution: DisputeResolution,
    adminId: string,
    em?: EntityManager,
  ): Promise<Dispute> {
    const repo = this.scoped(em);
    await repo.update(
      { id },
      {
        status: DisputeStatus.RESOLVED,
        resolution,
        resolvedByAdminId: adminId,
        resolvedAt: new Date(),
      },
    );
    return repo.findOneOrFail({ where: { id } });
  }
}
