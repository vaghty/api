import { Injectable } from '@nestjs/common';
import { Provider } from './entities/provider.entity';
import { ProviderRepository } from './repositories/provider.repository';
import { ServiceRepository } from './repositories/service.repository';
import { WorkingHoursRepository } from './repositories/working-hours.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { UpdateProviderDto } from './dto/update-provider.dto';
import { SetUsernameDto } from './dto/set-username.dto';
import { ProviderResponse } from './dto/provider.response';
import { ProviderReservationResponse } from './dto/provider-reservation.response';
import { ListProviderReservationsQueryDto } from './dto/list-provider-reservations.query';
import { RESERVED_USERNAMES } from './providers.constants';
import { derivePlaceholderUsername } from './utils/username-placeholder.util';
import { DomainException } from '../../common/exceptions/domain.exception';
import { Paginated } from '../../common/dto/paginated.response';

/**
 * The provider's own profile + username + reservation-calendar surface.
 * Photos, services, working hours, and exceptions each get their own focused
 * service (photos.service.ts, services.service.ts, working-hours.service.ts,
 * exceptions.service.ts) — this one owns exactly the Provider row itself and
 * the two things every other module needs to ask about a provider:
 * "is this profile bookable yet" (computeProfileComplete, also used by
 * AuthService on OTP verify) and "what does their calendar look like".
 */
@Injectable()
export class ProvidersService {
  constructor(
    private readonly providerRepository: ProviderRepository,
    private readonly serviceRepository: ServiceRepository,
    private readonly workingHoursRepository: WorkingHoursRepository,
    private readonly reservationRepository: ReservationRepository,
  ) {}

  async getMe(providerId: string): Promise<ProviderResponse> {
    const provider = await this.loadOwnProfile(providerId);
    const profileComplete = await this.computeProfileComplete(providerId);
    return ProviderResponse.fromEntity(provider, profileComplete);
  }

  async updateMe(
    providerId: string,
    dto: UpdateProviderDto,
  ): Promise<ProviderResponse> {
    const patch: Partial<
      Pick<
        Provider,
        'displayName' | 'category' | 'bio' | 'address' | 'preferredLang'
      >
    > = {};
    if (dto.displayName !== undefined) patch.displayName = dto.displayName;
    if (dto.category !== undefined) patch.category = dto.category;
    if (dto.bio !== undefined) patch.bio = dto.bio;
    if (dto.address !== undefined) patch.address = dto.address;
    if (dto.preferredLang !== undefined)
      patch.preferredLang = dto.preferredLang;

    // An empty body must not reach TypeORM's update() with zero columns to
    // set — short-circuit to a plain read instead (mirrors ClientsService).
    if (Object.keys(patch).length === 0) {
      return this.getMe(providerId);
    }

    await this.providerRepository.updateProfile(providerId, patch);
    return this.getMe(providerId);
  }

  /**
   * Set-once: allowed exactly once, only while the stored username is still
   * signup's own placeholder (see derivePlaceholderUsername's header for why
   * a null-check can't detect this on a NOT NULL column). The reserved-word
   * blocklist stops a provider impersonating the platform or a route
   * segment; the pre-check against existsByUsername is a UX nicety, while
   * the column's unique index (translated to USERNAME_TAKEN by the existing
   * exception filter) is the real guarantee under a concurrent race.
   */
  async setUsername(
    providerId: string,
    dto: SetUsernameDto,
  ): Promise<ProviderResponse> {
    const provider = await this.loadOwnProfile(providerId);

    if (RESERVED_USERNAMES.has(dto.username)) {
      throw new DomainException('USERNAME_RESERVED');
    }
    if (provider.username !== derivePlaceholderUsername(provider.phone)) {
      throw new DomainException('USERNAME_ALREADY_SET');
    }
    if (await this.providerRepository.existsByUsername(dto.username)) {
      throw new DomainException('USERNAME_TAKEN');
    }

    await this.providerRepository.setUsername(providerId, dto.username);
    return this.getMe(providerId);
  }

  /**
   * Whether the frontend should skip onboarding. A provider is complete only
   * once it has at least one active service AND at least one working-hours
   * row — the two things that make it actually bookable. Shared with
   * AuthService (called right after OTP verification) so there is exactly
   * one place this rule is computed, not two copies that can drift apart.
   */
  async computeProfileComplete(providerId: string): Promise<boolean> {
    const [serviceCount, workingHoursCount] = await Promise.all([
      this.serviceRepository.countActiveByProvider(providerId),
      this.workingHoursRepository.countByProvider(providerId),
    ]);
    return serviceCount > 0 && workingHoursCount > 0;
  }

  async listReservations(
    providerId: string,
    query: ListProviderReservationsQueryDto,
  ): Promise<Paginated<ProviderReservationResponse>> {
    const [rows, total] =
      await this.reservationRepository.listForProviderCalendar(providerId, {
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
        status: query.status,
        page: query.page,
        limit: query.limit,
      });
    return Paginated.of(
      rows.map((row) => ProviderReservationResponse.fromEntity(row)),
      total,
      query,
    );
  }

  /**
   * providerId comes from a verified JWT `sub`, which only ever exists
   * because OTP verification already created this row. A miss here would
   * mean the invariant was violated (e.g. the row was deleted out from under
   * a live token) — a real bug, not a client-facing 404, so it throws rather
   * than returning a DomainException (mirrors ClientsService.getMe).
   */
  private async loadOwnProfile(providerId: string): Promise<Provider> {
    const provider =
      await this.providerRepository.findByIdWithProfile(providerId);
    if (!provider) {
      throw new Error(`Provider ${providerId} not found despite a valid JWT`);
    }
    return provider;
  }
}
