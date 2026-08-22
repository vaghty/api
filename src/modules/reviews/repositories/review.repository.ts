import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { Review } from '../entities/review.entity';

export interface ReviewAggregate {
  /** Mean rating over visible reviews, or null when there are none. */
  average: number | null;
  count: number;
}

@Injectable()
export class ReviewRepository {
  constructor(
    @InjectRepository(Review)
    private readonly repo: Repository<Review>,
  ) {}

  private scoped(em?: EntityManager): Repository<Review> {
    return em ? em.getRepository(Review) : this.repo;
  }

  findByReservation(
    reservationId: string,
    em?: EntityManager,
  ): Promise<Review | null> {
    return this.scoped(em).findOne({ where: { reservationId } });
  }

  insert(
    data: Pick<
      Review,
      'reservationId' | 'clientId' | 'providerId' | 'rating' | 'comment'
    >,
    em?: EntityManager,
  ): Promise<Review> {
    const repo = this.scoped(em);
    return repo.save(repo.create(data));
  }

  /**
   * Visible reviews for one provider, newest first.
   *
   * Loads the client relation because the response renders the reviewer's
   * given name — and ONLY that. See ReviewResponse for why this is the one
   * place in the product where one client's data reaches another, and what is
   * deliberately left out of it.
   */
  listVisibleByProvider(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<[Review[], number]> {
    return this.repo.findAndCount({
      where: { providerId, hiddenAt: IsNull() },
      relations: { client: true },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
  }

  /**
   * Mean and count over visible reviews.
   *
   * Aggregated in SQL rather than by loading rows: this runs on every public
   * profile fetch — the most-hit endpoint in the product — and a provider with
   * four hundred reviews must not stream four hundred rows to compute one
   * number. Uses the partial index the migration creates.
   */
  async aggregateForProvider(providerId: string): Promise<ReviewAggregate> {
    const row = await this.repo
      .createQueryBuilder('review')
      .select('AVG(review.rating)', 'average')
      .addSelect('COUNT(*)', 'count')
      .where('review.provider_id = :providerId', { providerId })
      .andWhere('review.hidden_at IS NULL')
      .getRawOne<{ average: string | null; count: string }>();

    const count = Number(row?.count ?? 0);
    return {
      // AVG returns null for an empty set, and Number(null) is 0 — which would
      // render as a 0.0-star provider rather than as an unrated one.
      average: row?.average == null ? null : Number(row.average),
      count,
    };
  }

  /**
   * Aggregates for many providers at once.
   *
   * Exists so the public profile endpoint stays one query per provider rather
   * than one per provider plus one for reviews; kept separate from
   * `aggregateForProvider` because the single-provider path is by far the
   * common one and should not pay for a GROUP BY.
   */
  async aggregateForProviders(
    providerIds: string[],
  ): Promise<Map<string, ReviewAggregate>> {
    const result = new Map<string, ReviewAggregate>();
    if (providerIds.length === 0) return result;

    const rows = await this.repo
      .createQueryBuilder('review')
      .select('review.provider_id', 'providerId')
      .addSelect('AVG(review.rating)', 'average')
      .addSelect('COUNT(*)', 'count')
      .where('review.provider_id IN (:...providerIds)', { providerIds })
      .andWhere('review.hidden_at IS NULL')
      .groupBy('review.provider_id')
      .getRawMany<{ providerId: string; average: string; count: string }>();

    for (const row of rows) {
      result.set(row.providerId, {
        average: Number(row.average),
        count: Number(row.count),
      });
    }
    return result;
  }
}
