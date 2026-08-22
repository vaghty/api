import { Injectable } from '@nestjs/common';
import { ReviewRepository } from './repositories/review.repository';
import { CreateReviewDto } from './dto/create-review.dto';
import { ReviewResponse } from './dto/review.response';
import { Review } from './entities/review.entity';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { PublicCacheService } from '../public/public-cache.service';
import { DomainException } from '../../common/exceptions/domain.exception';
import { ReservationStatus } from '../../common/enums';

@Injectable()
export class ReviewsService {
  constructor(
    private readonly reviews: ReviewRepository,
    private readonly reservations: ReservationRepository,
    private readonly providers: ProviderRepository,
    private readonly publicCache: PublicCacheService,
  ) {}

  /**
   * A client rating a visit that actually happened.
   *
   * The three guards, in the order they matter:
   *
   * 1. **Ownership.** Only the client on the reservation may review it. The
   *    controller's role guard proves they are *a* client; this proves they
   *    are *this* one.
   * 2. **Completed only.** A booking that was cancelled, no-showed or is still
   *    upcoming has no visit to rate. Restricting to `completed` is what makes
   *    the number on a provider's page mean "people who sat in the chair".
   * 3. **Once.** Enforced by a unique index as well as this read, because two
   *    concurrent submits would both pass a read-then-write check.
   */
  async create(
    clientId: string,
    reservationId: string,
    dto: CreateReviewDto,
  ): Promise<ReviewResponse> {
    const reservation = await this.reservations.findById(reservationId);
    if (!reservation) {
      throw new DomainException('NOT_FOUND');
    }
    if (reservation.clientId !== clientId) {
      throw new DomainException('FORBIDDEN_NOT_OWNER');
    }
    if (reservation.status !== ReservationStatus.COMPLETED) {
      throw new DomainException('REVIEW_NOT_ALLOWED');
    }

    const existing = await this.reviews.findByReservation(reservationId);
    if (existing) {
      throw new DomainException('REVIEW_ALREADY_EXISTS');
    }

    const created = await this.reviews.insert({
      reservationId,
      clientId,
      providerId: reservation.providerId,
      rating: dto.rating,
      // Empty string and whitespace both mean "rating only". Storing null
      // rather than '' keeps `comment IS NOT NULL` an honest filter.
      comment: dto.comment?.trim() || null,
    });

    /**
     * The public profile carries `ratingAverage`/`ratingCount` and is cached
     * for 60s, so without this a new review is invisible on the provider's own
     * page for up to a minute — including to the person who just wrote it,
     * which reads as the submission having failed.
     *
     * Best-effort on purpose: the review is already committed, and a cache
     * that could not be cleared is a stale number for under a minute, not a
     * reason to fail a request that succeeded.
     */
    try {
      const provider = await this.providers.findById(reservation.providerId);
      if (provider?.username) {
        this.publicCache.invalidate(provider.username);
      }
    } catch {
      // Deliberately swallowed — see above.
    }

    return ReviewResponse.fromEntity(created, null);
  }

  /** Whether this reservation can still be reviewed, for the client's own UI. */
  async statusFor(
    clientId: string,
    reservationId: string,
  ): Promise<{ canReview: boolean; existing: ReviewResponse | null }> {
    const reservation = await this.reservations.findById(reservationId);
    if (!reservation || reservation.clientId !== clientId) {
      return { canReview: false, existing: null };
    }
    const existing = await this.reviews.findByReservation(reservationId);
    return {
      canReview:
        reservation.status === ReservationStatus.COMPLETED && existing === null,
      existing: existing ? ReviewResponse.fromEntity(existing, null) : null,
    };
  }

  listForProvider(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<[Review[], number]> {
    return this.reviews.listVisibleByProvider(providerId, page, limit);
  }
}
