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

  findById(id: string): Promise<Dispute | null> {
    return this.repo.findOne({ where: { id } });
  }

  insert(data: DisputeInsertData, em?: EntityManager): Promise<Dispute> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /**
   * relations: reservation -> provider/client/payment/lineItems, plus
   * raisedByClient — the admin dispute queue needs full context in one
   * query, not N+1. Ordered oldest-open-first (FIFO), matching how a human
   * admin should actually work the queue.
   */
  listOpenPaged(page: number, limit: number): Promise<[Dispute[], number]> {
    return this.repo.findAndCount({
      where: { status: DisputeStatus.OPEN },
      relations: {
        reservation: {
          provider: true,
          client: true,
          payments: true,
          lineItems: true,
        },
        raisedByClient: true,
      },
      order: { createdAt: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /**
   * Same relation shape as listOpenPaged, without the OPEN filter — used to
   * build the full-context response after resolve() runs, since a just-
   * resolved dispute no longer matches listOpenPaged's WHERE.
   */
  findByIdWithContext(id: string): Promise<Dispute | null> {
    return this.repo.findOne({
      where: { id },
      relations: {
        reservation: {
          provider: true,
          client: true,
          payments: true,
          lineItems: true,
        },
        raisedByClient: true,
      },
    });
  }

  /** Point-in-time count, unscoped by date — "how many need admin attention right now", not "how many opened in [from,to)". */
  countOpen(): Promise<number> {
    return this.repo.count({ where: { status: DisputeStatus.OPEN } });
  }

  /**
   * Sets status=RESOLVED + resolution + resolvedByAdminId + resolvedAt +
   * resolutionNote. Does NOT touch the underlying reservation's status — a
   * dispute records WHO was right, not a new attendance fact (the
   * reservation stays no_show_client either way; see the payouts
   * aggregation query for how `upheld` vs `overturned` changes what happens
   * next). Callers must guard against double-resolving (DISPUTE_ALREADY_RESOLVED)
   * before calling this — this method itself has no such check.
   */
  async resolve(
    id: string,
    resolution: DisputeResolution,
    adminId: string,
    note?: string,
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
        resolutionNote: note ?? null,
      },
    );
    return repo.findOneOrFail({ where: { id } });
  }
}
