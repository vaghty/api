import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { WorkingHours } from '../entities/working-hours.entity';

type WorkingHoursRow = Pick<
  WorkingHours,
  'dayOfWeek' | 'startTime' | 'endTime'
>;

/**
 * The ONLY class allowed to touch TypeORM for the working_hours table.
 * `replaceAllForProvider` is the one method here that requires a caller-
 * supplied transaction — see its own comment for why that's non-negotiable.
 */
@Injectable()
export class WorkingHoursRepository {
  constructor(
    @InjectRepository(WorkingHours)
    private readonly repo: Repository<WorkingHours>,
  ) {}

  private scoped(em?: EntityManager): Repository<WorkingHours> {
    return em ? em.getRepository(WorkingHours) : this.repo;
  }

  listByProvider(providerId: string): Promise<WorkingHours[]> {
    return this.repo.find({
      where: { providerId },
      order: { dayOfWeek: 'ASC', startTime: 'ASC' },
    });
  }

  listByProviderAndDay(
    providerId: string,
    dayOfWeek: number,
  ): Promise<WorkingHours[]> {
    return this.repo.find({
      where: { providerId, dayOfWeek },
      order: { startTime: 'ASC' },
    });
  }

  /**
   * COUNT of a provider's working-hours rows. Used by the auth verify flow to
   * derive `profileComplete`: with zero rows a provider is "closed every day"
   * and cannot take a booking, so onboarding isn't finished. A count, not a
   * fetch — emptiness is all the caller needs.
   */
  countByProvider(providerId: string): Promise<number> {
    return this.repo.countBy({ providerId });
  }

  /**
   * Bulk replace of a provider's entire weekly template: delete every
   * existing row, then insert the new set, both inside the ONE transaction
   * the caller opened. `em` is REQUIRED (not optional) so this method can
   * only be invoked from inside `dataSource.transaction(...)` — an
   * un-transacted delete-then-insert would let a crash (or even a
   * concurrent read) between the two statements observe a provider with
   * zero working hours: a false "fully unavailable" state that never
   * actually existed.
   *
   * No try/catch around the insert: if two rows in `rows` overlap for the
   * same day, the `no_overlapping_working_hours` EXCLUDE constraint throws
   * Postgres 23P01, and that must roll back the delete too — swallowing it
   * here would leave the provider with fewer working-hour rows than before
   * the failed replace attempt.
   */
  async replaceAllForProvider(
    providerId: string,
    rows: WorkingHoursRow[],
    em: EntityManager,
  ): Promise<WorkingHours[]> {
    const repo = this.scoped(em);
    await repo.delete({ providerId });
    if (rows.length === 0) {
      return [];
    }
    return repo.save(repo.create(rows.map((row) => ({ ...row, providerId }))));
  }
}
