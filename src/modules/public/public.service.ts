import { Injectable } from '@nestjs/common';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { ProviderPhotoRepository } from '../providers/repositories/provider-photo.repository';
import { ServiceRepository } from '../providers/repositories/service.repository';
import { Provider } from '../providers/entities/provider.entity';
import { AvailabilityService } from '../availability/availability.service';
import { PublicCacheService } from './public-cache.service';
import { PublicProviderResponse } from './dto/public-provider.response';
import { DayAvailabilityResponse } from './dto/day-availability.response';
import { NextAvailableResponse } from './dto/next-available.response';
import { DomainException } from '../../common/exceptions/domain.exception';

/**
 * The read-only surface behind uranium.com/:username — zero auth, zero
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
  ) {}

  /** The only method that reads/writes PublicCacheService — availability below is deliberately never cached. */
  async getProfile(username: string): Promise<PublicProviderResponse> {
    const cached = this.cache.get(username);
    if (cached) {
      return cached;
    }

    const provider = await this.loadApprovedProvider(username);
    const [photos, services] = await Promise.all([
      this.providerPhotoRepository.listByProvider(provider.id),
      this.serviceRepository.listByProvider(provider.id, {
        activeOnly: true,
      }),
    ]);

    const response = PublicProviderResponse.build(provider, photos, services);
    this.cache.set(username, response);
    return response;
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
