import { Injectable } from '@nestjs/common';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { ProviderPhotoRepository } from '../providers/repositories/provider-photo.repository';
import { ServiceRepository } from '../providers/repositories/service.repository';
import { Provider } from '../providers/entities/provider.entity';
import { AvailabilityService } from '../availability/availability.service';
import { PublicCacheService } from './public-cache.service';
import { PublicProviderResponse } from './dto/public-provider.response';
import { QuoteQueryDto } from './dto/quote.query';
import { DepositFloorReason, QuoteResponse } from './dto/quote.response';
import { DayAvailabilityResponse } from './dto/day-availability.response';
import { NextAvailableResponse } from './dto/next-available.response';
import { DomainException } from '../../common/exceptions/domain.exception';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { PlatformSettingKey } from '../../common/enums';
import {
  computeBlendedDepositFloor,
  computeRemainder,
} from '../pricing/deposit.calculator';
import { computeGuaranteeFee } from '../pricing/guarantee-fee.calculator';
import { applyBasisPoints } from '../../common/utils/basis-points.util';
import { ReviewRepository } from '../reviews/repositories/review.repository';
import { ReviewResponse } from '../reviews/dto/review.response';
import { Paginated } from '../../common/dto/paginated.response';
import { PaginationQueryDto } from '../../common/dto/pagination.query';

/**
 * The read-only surface behind vaghty.com/:username — zero auth, zero
 * business-rule mutation, safe to scrape. Every method routes through
 * loadApprovedProvider so "pending/suspended/unknown username all 404
 * identically" is enforced in exactly one place, matching
 * ProviderRepository.findApprovedByUsername's own guarantee (docs/roadmap.md
 * §E: PROVIDER_NOT_FOUND is thrown for "unknown username, or provider not
 * approved" — no separate status check exists anywhere in this class).
 */
@Injectable()
export class PublicService {
  constructor(
    private readonly providerRepository: ProviderRepository,
    private readonly providerPhotoRepository: ProviderPhotoRepository,
    private readonly serviceRepository: ServiceRepository,
    private readonly availabilityService: AvailabilityService,
    private readonly cache: PublicCacheService,
    private readonly platformSettings: PlatformSettingsService,
    private readonly reviews: ReviewRepository,
  ) {}

  /** The only method that reads/writes PublicCacheService — availability below is deliberately never cached. */
  async getProfile(username: string): Promise<PublicProviderResponse> {
    const cached = this.cache.get(username);
    if (cached) {
      return cached;
    }

    const provider = await this.loadApprovedProvider(username);
    const [photos, services, rating] = await Promise.all([
      this.providerPhotoRepository.listByProvider(provider.id),
      this.serviceRepository.listByProvider(provider.id, {
        activeOnly: true,
      }),
      // In the same Promise.all rather than after it: this is the most-hit
      // endpoint in the product and the aggregate is independent of the other
      // two, so serialising it would add a round-trip to every profile view.
      this.reviews.aggregateForProvider(provider.id),
    ]);

    const response = PublicProviderResponse.build(
      provider,
      photos,
      services,
      rating,
    );
    this.cache.set(username, response);
    return response;
  }

  /**
   * A provider's visible reviews, newest first.
   *
   * Resolves the username through `loadApprovedProvider` so an unapproved or
   * unknown provider 404s here exactly as it does on the profile — otherwise
   * this endpoint would confirm the existence of accounts the profile hides.
   */
  async listReviews(
    username: string,
    query: PaginationQueryDto,
  ): Promise<Paginated<ReviewResponse>> {
    const provider = await this.loadApprovedProvider(username);
    const [rows, total] = await this.reviews.listVisibleByProvider(
      provider.id,
      query.page,
      query.limit,
    );
    return Paginated.of(
      rows.map((review) =>
        ReviewResponse.fromEntity(review, review.client?.name ?? null),
      ),
      total,
      query,
    );
  }

  async getAvailability(
    username: string,
    date: string,
  ): Promise<DayAvailabilityResponse> {
    const provider = await this.loadApprovedProvider(username);
    const availability = await this.availabilityService.computeDay(
      provider.id,
      date,
    );
    return DayAvailabilityResponse.build(date, availability);
  }

  async getNextAvailable(
    username: string,
    durationMin: number,
  ): Promise<NextAvailableResponse> {
    const provider = await this.loadApprovedProvider(username);
    const startTime = await this.availabilityService.findNextAvailable(
      provider.id,
      durationMin,
    );
    return NextAvailableResponse.build(startTime);
  }

  /**
   * Price a basket before any hold exists.
   *
   * Mirrors the hold path's pricing sequence exactly — same three calculators,
   * same order, same `platform_settings` snapshot — so a client is never shown
   * a number the hold would then disagree with. The one intentional difference
   * is the credibility floor, which this endpoint does not apply; see
   * QuoteResponse's class comment for why.
   */
  async getQuote(
    username: string,
    query: QuoteQueryDto,
  ): Promise<QuoteResponse> {
    const provider = await this.loadApprovedProvider(username);

    const services = await this.serviceRepository.findActiveOwnedByIds(
      query.serviceIds,
      provider.id,
    );
    // Same partial-match rule as createHold: a basket referencing an inactive
    // or someone else's service is not a 404, it is an unavailable service.
    if (services.length !== query.serviceIds.length) {
      throw new DomainException('SERVICE_NOT_AVAILABLE');
    }

    const totalPriceRial = services.reduce((sum, s) => sum + s.priceRial, 0);
    const totalDurationMin = services.reduce(
      (sum, s) => sum + s.durationMin,
      0,
    );
    const isFree = totalPriceRial === 0;

    const settings = await this.platformSettings.getSnapshot();
    const platformMinBp = settings[PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP];

    // clientMinDepositFloorBp is 0 here, not the caller's real credibility
    // floor — this endpoint is unauthenticated and must not become an oracle
    // for a stranger's no-show history.
    const floor = computeBlendedDepositFloor(
      services.map((service) => ({
        priceRial: service.priceRial,
        depositFloorBp: service.depositFloorBp,
      })),
      platformMinBp,
      0,
    );

    // Clamp rather than reject: a slider should be draggable without every
    // intermediate position producing a failed request. The hold still
    // validates strictly via assertDepositWithinBand.
    const requested = query.depositRial ?? floor.floorRial;
    const depositRial = Math.min(
      Math.max(requested, floor.floorRial),
      floor.maxRial,
    );

    const guaranteeFeeRial = isFree
      ? 0
      : computeGuaranteeFee(
          totalPriceRial,
          settings[PlatformSettingKey.GUARANTEE_FEE_RATE_BP],
          settings[PlatformSettingKey.GUARANTEE_FEE_CAP_RIAL],
        );

    // Which rule actually bound the floor. Compare the platform-wide amount
    // against the blended per-service amount: if the services alone already
    // demanded at least as much, the provider's own policy is the binding one.
    const platformFloorRial = applyBasisPoints(totalPriceRial, platformMinBp);
    const floorReason: DepositFloorReason =
      floor.floorRial > platformFloorRial ? 'service' : 'platform';

    return {
      totalPriceRial,
      totalDurationMin,
      depositFloorBp: floor.effectiveFloorBp,
      minDepositRial: floor.floorRial,
      maxDepositRial: floor.maxRial,
      depositRial,
      depositClamped: depositRial !== requested,
      guaranteeFeeRial,
      payableNowRial: depositRial + guaranteeFeeRial,
      remainderRial: computeRemainder(totalPriceRial, depositRial),
      floorReason,
      isFree,
    };
  }

  /**
   * WHERE username=$1 AND status='approved', so a pending provider, a
   * suspended provider, and a username that was never registered all reach
   * this same branch — there is no separate "is it visible" check anywhere
   * else that could drift out of sync (docs/roadmap.md §D's comment on
   * ProviderRepository.findApprovedByUsername).
   */
  private async loadApprovedProvider(username: string): Promise<Provider> {
    const provider =
      await this.providerRepository.findApprovedByUsername(username);
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }
    return provider;
  }
}
