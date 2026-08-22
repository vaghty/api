import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, EntityManager, MoreThanOrEqual, Repository } from 'typeorm';
import { Exception } from '../entities/exception.entity';

type InsertExceptionData = Pick<Exception, 'providerId' | 'date'> &
  Partial<Pick<Exception, 'startTime' | 'endTime' | 'type' | 'note'>>;

/**
 * The ONLY class allowed to touch TypeORM for the exceptions table (one-off
 * availability overrides — day off / custom block; see the entity's own
 * header for why it's named `Exception` rather than something availability-
 * specific). Any file that also needs the JS error type should alias this
 * import: `import { Exception as AvailabilityException } from '...'`.
 */
@Injectable()
export class ExceptionRepository {
  constructor(
    @InjectRepository(Exception) private readonly repo: Repository<Exception>,
  ) {}

  private scoped(em?: EntityManager): Repository<Exception> {
    return em ? em.getRepository(Exception) : this.repo;
  }

  /** date >= fromDate, ordered ascending — the provider's own "upcoming overrides" list. */
  listUpcoming(providerId: string, fromDate: string): Promise<Exception[]> {
    return this.repo.find({
      where: { providerId, date: MoreThanOrEqual(fromDate) },
      order: { date: 'ASC' },
    });
  }

  /**
   * Overrides falling inside an inclusive Tehran date range — the agenda's
   * slice (B6), as opposed to listUpcoming's open-ended "everything from
   * today on".
   *
   * `date` is a DATE column holding a Tehran calendar date, so this compares
   * strings and needs no zone conversion: the range endpoints arrive in the
   * same `YYYY-MM-DD` form the column stores, and that form sorts
   * lexicographically in the same order it sorts chronologically.
   */
  listInRange(
    providerId: string,
    fromDate: string,
    toDate: string,
  ): Promise<Exception[]> {
    return this.repo.find({
      where: { providerId, date: Between(fromDate, toDate) },
      order: { date: 'ASC' },
    });
  }

  /** A single date can carry more than one row (e.g. two distinct custom blocks in one day). */
  listByDate(providerId: string, isoDate: string): Promise<Exception[]> {
    return this.repo.find({ where: { providerId, date: isoDate } });
  }

  insert(data: InsertExceptionData, em?: EntityManager): Promise<Exception> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  findOwned(id: string, providerId: string): Promise<Exception | null> {
    return this.repo.findOne({ where: { id, providerId } });
  }

  async remove(id: string, em?: EntityManager): Promise<void> {
    await this.scoped(em).delete({ id });
  }
}
