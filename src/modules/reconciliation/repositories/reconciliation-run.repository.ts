import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { ReconciliationRun } from '../entities/reconciliation-run.entity';
import { ReconciliationStatus } from '../../../common/enums';

/** The only class allowed to touch TypeORM for reconciliation_runs. */
@Injectable()
export class ReconciliationRunRepository {
  constructor(
    @InjectRepository(ReconciliationRun)
    private readonly repo: Repository<ReconciliationRun>,
  ) {}

  private scoped(em?: EntityManager): Repository<ReconciliationRun> {
    return em ? em.getRepository(ReconciliationRun) : this.repo;
  }

  async insert(
    data: Partial<ReconciliationRun>,
    em?: EntityManager,
  ): Promise<ReconciliationRun> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /**
   * Saves rather than updates so the jsonb `findings` column round-trips
   * through the entity's own typing — TypeORM's partial-update type cannot
   * express an arbitrary object literal.
   */
  async update(
    id: string,
    data: Partial<ReconciliationRun>,
    em?: EntityManager,
  ): Promise<void> {
    const repo = this.scoped(em);
    await repo.save(repo.create({ ...data, id }));
  }

  findByDate(runDate: string): Promise<ReconciliationRun | null> {
    return this.repo.findOne({ where: { runDate } });
  }

  /**
   * The most recent clean run, for the readiness probe. "Clean" excludes
   * UNAVAILABLE deliberately — a run that could not reach Vandar proves
   * nothing about whether the books balance.
   */
  findLastMatched(): Promise<ReconciliationRun | null> {
    return this.repo.findOne({
      where: { status: ReconciliationStatus.MATCHED },
      order: { runDate: 'DESC' },
    });
  }

  listRecent(limit: number): Promise<ReconciliationRun[]> {
    return this.repo.find({ order: { runDate: 'DESC' }, take: limit });
  }
}
