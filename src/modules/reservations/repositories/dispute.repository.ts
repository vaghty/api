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
   * query, not N+1.
   *
   * `status` is a parameter rather than a constant because a resolution is a
   * money decision and a decision nobody can read back is write-only. An
   * absent status still means OPEN, so the queue's own default and every
   * existing caller are unchanged.
   *
   * The ORDER flips with it, and deliberately: the open queue is work waiting
   * and is worked oldest-first, while the resolved list is a record and is
   * read newest-first — "what did we just decide" is the question it is
   * opened with. Sorting an audit list FIFO would bury today's decision behind
   * every dispute the platform has ever settled.
   */
  listPaged(
    page: number,
    limit: number,
    status: DisputeStatus = DisputeStatus.OPEN,
  ): Promise<[Dispute[], number]> {
    const resolved = status === DisputeStatus.RESOLVED;
    return this.repo.findAndCount({
      where: { status },
      relations: {
        reservation: {
          provider: true,
          client: true,
          payments: true,
          lineItems: true,
        },
        raisedByClient: true,
      },
      order: resolved ? { resolvedAt: 'DESC' } : { createdAt: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /**
   * Same relation shape as listPaged, without any status filter — used to
   * build the full-context response after resolve() runs, since a just-
   * resolved dispute no longer matches the queue's default WHERE.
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
