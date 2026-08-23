import { Injectable } from '@nestjs/common';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { ProviderPhotoRepository } from '../providers/repositories/provider-photo.repository';
import { ServiceRepository } from '../providers/repositories/service.repository';
import { Provider } from '../providers/entities/provider.entity';
import { AvailabilityService } from '../availability/availability.service';
import { PublicCacheService } from './public-cache.service';
import { PublicProviderResponse } from './dto/public-provider.response';
import { QuoteQueryDto } from './dto/quote.query';
import { QuoteResponse } from './dto/quote.response';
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
import { ReviewRepository } from '../reviews/repositories/review.repository';
import { ReviewResponse } from '../reviews/dto/review.response';
import { Paginated } from '../../common/dto/paginated.response';
import { PaginationQueryDto } from '../../common/dto/pagination.query';
import { CredibilityService } from '../credibility/credibility.service';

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
    private readonly credibility: CredibilityService,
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
   * a number the hold would then disagree with.
   *
   * That now includes the credibility floor, which this endpoint used to skip
   * unconditionally. Skipping it did not merely make the quote approximate: a
   * client whose floor is raised was quoted a band the hold then REJECTED, so
   * they could not book at all. It is applied when — and only when — the
   * caller presented their own bearer token. See QuoteResponse's class
   * comment for why a token is safe here and a phone number was not.
   */
  async getQuote(
    username: string,
    query: QuoteQueryDto,
    /**
     * The authenticated caller, when there is one. Their own credibility
     * floor is applied; there is no way to ask about anybody else.
     */
    clientId?: string,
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

    // The caller's OWN credibility floor, or zero when nobody is signed in.
    // Never a floor looked up from a supplied identifier: this route accepts
    // no phone and no client id, so the only history it can price against is
    // the bearer's, which is not a disclosure.
    //
    // Forgiving on failure, matching CredibilityService.getMinDepositBp's own
    // posture: a broken lookup should quote at the ordinary floor rather than
    // fail the page. The hold still applies the real floor, so the failure
    // mode is the old behaviour, not a cheaper booking.
    const clientMinBp = clientId
      ? await this.credibility.getMinDepositBp(clientId)
      : 0;

    const floor = computeBlendedDepositFloor(
      services.map((service) => ({
        priceRial: service.priceRial,
        depositFloorBp: service.depositFloorBp,
      })),
      platformMinBp,
      clientMinBp,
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
      // Straight from the calculator that decided the floor, never re-derived
      // from its output — the re-derivation is what reported a credibility
      // floor as the salon's own policy.
      floorReason: floor.reason,
      credibilityFloorBp: clientMinBp,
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
