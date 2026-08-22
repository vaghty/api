import { Injectable } from '@nestjs/common';
import { Provider } from './entities/provider.entity';
import { ProviderRepository } from './repositories/provider.repository';
import { ServiceRepository } from './repositories/service.repository';
import { WorkingHoursRepository } from './repositories/working-hours.repository';
import { ExceptionRepository } from './repositories/exception.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { UpdateProviderDto } from './dto/update-provider.dto';
import { SetUsernameDto } from './dto/set-username.dto';
import { ProviderResponse } from './dto/provider.response';
import { ProviderReservationResponse } from './dto/provider-reservation.response';
import { ListProviderReservationsQueryDto } from './dto/list-provider-reservations.query';
import { AgendaQueryDto } from './dto/agenda.query';
import { AgendaResponse } from './dto/agenda.response';
import { UsernameAvailabilityResponse } from './dto/username-availability.response';
import { groupByDay } from './dto/working-hours.response';
import { ExceptionResponse } from './dto/exception.response';
import {
  tehranDateRangeToUtcInterval,
  tehranInclusiveDayCount,
} from './utils/tehran-schedule.util';
import {
  AGENDA_MAX_RANGE_DAYS,
  RESERVED_USERNAMES,
  USERNAME_PATTERN,
} from './providers.constants';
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
    private readonly exceptionRepository: ExceptionRepository,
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
   * Changeable as often as the provider likes.
   *
   * This was originally set-once, guarded by comparing the stored username
   * against signup's placeholder. That guard was removed deliberately: a
   * provider who typos their own shop name on day one had no way back, and
   * support-editing a unique column by hand is a worse answer than allowing
   * the change.
   *
   * The cost is real and accepted — the public link `vaghty.com/{username}`
   * is what providers put in an Instagram bio, so a rename breaks every link
   * already shared and frees the old name for someone else to claim. The
   * frontend warns about exactly that before submitting. If link rot bites in
   * practice, the fix is a redirect table of retired usernames, not a return
   * to set-once.
   *
   * The reserved-word blocklist still stops a provider impersonating the
   * platform or shadowing a route segment; the existsByUsername pre-check is
   * a UX nicety, while the column's unique index (translated to
   * USERNAME_TAKEN by the exception filter) is the real guarantee under a
   * concurrent race.
   */
  async setUsername(
    providerId: string,
    dto: SetUsernameDto,
  ): Promise<ProviderResponse> {
    const provider = await this.loadOwnProfile(providerId);

    if (RESERVED_USERNAMES.has(dto.username)) {
      throw new DomainException('USERNAME_RESERVED');
    }
    // Re-submitting the current name is a no-op, not a conflict — otherwise a
    // form that always sends its field would fail on an unchanged save.
    if (provider.username === dto.username) {
      return this.getMe(providerId);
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
   * B6 — everything a calendar needs to paint a date range, in one query set.
   *
   * Replaces the three-call composition the providers app does today, and
   * with it the 100-row page cap that silently truncates a busy provider's
   * month. The range bound is checked HERE rather than only in AgendaQueryDto,
   * because the DTO guards one HTTP shape while this method is the thing that
   * is actually unsafe unbounded — a future internal caller that skips the
   * DTO must still hit the bound.
   *
   * Reservations are range-filtered; the working-hours template is a weekly
   * pattern and is always returned whole (7 entries); exceptions are
   * range-filtered because they are per-date.
   */
  async getAgenda(
    providerId: string,
    query: AgendaQueryDto,
  ): Promise<AgendaResponse> {
    const days = tehranInclusiveDayCount(query.from, query.to);
    // A backwards range (to < from) lands here as a non-positive count and is
    // rejected by the same check — it does not need a second error code, and
    // silently returning nothing for it would look like "no bookings".
    if (days < 1 || days > AGENDA_MAX_RANGE_DAYS) {
      throw new DomainException('DATE_OUT_OF_RANGE');
    }

    const { start, end } = tehranDateRangeToUtcInterval(query.from, query.to);
    const [reservations, workingHours, exceptions] = await Promise.all([
      this.reservationRepository.listForProviderRange(providerId, start, end),
      this.workingHoursRepository.listByProvider(providerId),
      this.exceptionRepository.listInRange(providerId, query.from, query.to),
    ]);

    return {
      from: query.from,
      to: query.to,
      reservations: reservations.map((row) =>
        ProviderReservationResponse.fromEntity(row),
      ),
      workingHours: groupByDay(workingHours),
      exceptions: exceptions.map((row) => ExceptionResponse.fromEntity(row)),
    };
  }

  /**
   * B10 — "can I have this username?", for the onboarding field.
   *
   * Runs the SAME three checks setUsername runs, in the same order, so the
   * preview cannot disagree with the commit: shape, then the reserved list,
   * then uniqueness. The username grammar now lives in one exported constant
   * that both SetUsernameDto and this method read, rather than a regex
   * written out twice that drifts the first time somebody widens it.
   *
   * `reason` is deliberately distinct per failure. A provider told "taken"
   * when the real answer is "reserved" will sit there trying variations of a
   * name they can never have.
   *
   * RESERVED_USERNAMES stays server-side: shipping the list would hand an
   * attacker the platform's own route table, and the check is one string
   * comparison here anyway.
   */
  async checkUsernameAvailability(
    username: string,
  ): Promise<UsernameAvailabilityResponse> {
    if (!USERNAME_PATTERN.test(username)) {
      return { username, available: false, reason: 'format' };
    }
    if (RESERVED_USERNAMES.has(username)) {
      return { username, available: false, reason: 'reserved' };
    }
    if (await this.providerRepository.existsByUsername(username)) {
      return { username, available: false, reason: 'taken' };
    }
    return { username, available: true, reason: null };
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
