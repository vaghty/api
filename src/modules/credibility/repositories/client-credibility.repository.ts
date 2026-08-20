import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { ClientCredibility } from '../entities/client-credibility.entity';
import { CredibilityTier } from '../../../common/enums';

/** The ONLY class allowed to touch TypeORM for the client_credibility table. */
@Injectable()
export class ClientCredibilityRepository {
  constructor(
    @InjectRepository(ClientCredibility)
    private readonly repo: Repository<ClientCredibility>,
  ) {}

  private scoped(em?: EntityManager): Repository<ClientCredibility> {
    return em ? em.getRepository(ClientCredibility) : this.repo;
  }

  findByClient(
    clientId: string,
    em?: EntityManager,
  ): Promise<ClientCredibility | null> {
    return this.scoped(em).findOne({ where: { clientId } });
  }

  async upsert(
    clientId: string,
    data: {
      tier: CredibilityTier;
      noShowCount: number;
      lateCancelCount: number;
      completedCount: number;
      effectiveMinDepositBp: number;
    },
    em?: EntityManager,
  ): Promise<void> {
    const repo = this.scoped(em);
    // ON CONFLICT rather than find-then-save: two terminal outcomes for the
    // same client can resolve concurrently, and the loser of a check-then-
    // insert race would hit the unique index.
    await repo
      .createQueryBuilder()
      .insert()
      .into(ClientCredibility)
      .values({ clientId, ...data, lastRecalculatedAt: new Date() })
      .orUpdate(
        [
          'tier',
          'no_show_count',
          'late_cancel_count',
          'completed_count',
          'effective_min_deposit_bp',
          'last_recalculated_at',
        ],
        ['client_id'],
      )
      .execute();
  }

  /** Clients whose counts may have aged out of the window. */
  findStale(limit: number): Promise<ClientCredibility[]> {
    return this.repo.find({
      where: {},
      order: { lastRecalculatedAt: { direction: 'ASC', nulls: 'FIRST' } },
      take: limit,
    });
  }
}
