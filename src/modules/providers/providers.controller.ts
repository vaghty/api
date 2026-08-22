import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { ProvidersService } from './providers.service';
import { ServicesService } from './services.service';
import { WorkingHoursService } from './working-hours.service';
import { ExceptionsService } from './exceptions.service';
import { PhotosService } from './photos.service';
import { StatsService } from './stats.service';
import { CrmService } from './crm.service';
import { UpdateProviderDto } from './dto/update-provider.dto';
import { SetUsernameDto } from './dto/set-username.dto';
import { CreateServiceDto } from './dto/create-service.dto';
import { UpdateServiceDto } from './dto/update-service.dto';
import { PutWorkingHoursDto } from './dto/put-working-hours.dto';
import { CreateExceptionDto } from './dto/create-exception.dto';
import { ListProviderReservationsQueryDto } from './dto/list-provider-reservations.query';
import { AgendaQueryDto } from './dto/agenda.query';
import { UsernameAvailabilityQueryDto } from './dto/username-availability.query';
import { ReorderPhotosDto } from './dto/reorder-photos.dto';
import { ProviderResponse } from './dto/provider.response';
import { ProviderPhotoResponse } from './dto/provider-photo.response';
import { ServiceResponse } from './dto/service.response';
import {
  PutWorkingHoursResponse,
  WorkingHoursDayResponse,
} from './dto/working-hours.response';
import {
  CreateExceptionResponse,
  ExceptionResponse,
} from './dto/exception.response';
import { ProviderReservationResponse } from './dto/provider-reservation.response';
import { AgendaResponse } from './dto/agenda.response';
import { UsernameAvailabilityResponse } from './dto/username-availability.response';
import { ListProviderClientsQueryDto } from './dto/list-provider-clients.query';
import {
  ProviderClientDetailResponse,
  ProviderClientResponse,
} from './dto/provider-client.response';
import { StatsRangeQueryDto } from './dto/stats-range.query';
import { StatsTimeseriesQueryDto } from './dto/stats-timeseries.query';
import {
  StatsBreakdownResponse,
  StatsSummaryResponse,
  StatsTimeseriesResponse,
} from './dto/stats.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { DomainException } from '../../common/exceptions/domain.exception';
import { Paginated } from '../../common/dto/paginated.response';

/**
 * The provider self-service surface: profile, username, photos, services,
 * working hours, exceptions, and a read-only reservation calendar. Ownership
 * is inherent everywhere here — every route keys off request.user.sub, so
 * OwnershipGuard is unnecessary; the four sub-resource repositories
 * (photos/services/exceptions) enforce ownership via findOwned(id,
 * providerId) instead (docs/roadmap.md Phase 7). `@Roles('provider')` is
 * applied per-method, not at class level, as a matter of convention across
 * every controller in this codebase — RolesGuard now reads `@Roles()` via
 * `getAllAndOverride([handler, class])` (Phase 16 hardening), so a
 * class-level `@Roles()` would in fact work too, but per-method keeps the
 * required role visible right next to each handler. Zero business logic in
 * this class: every handler validates via a DTO and delegates to one
 * service. ApiThrottlerGuard applies the generous 'api' catch-all tier
 * (Phase 16 — this controller had zero rate limiting before); the other
 * three named tiers don't apply here, so the class skips them uniformly.
 */
@ApiTags('providers')
@ApiBearerAuth()
@Controller('providers/me')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class ProvidersController {
  constructor(
    private readonly providersService: ProvidersService,
    private readonly servicesService: ServicesService,
    private readonly workingHoursService: WorkingHoursService,
    private readonly exceptionsService: ExceptionsService,
    private readonly photosService: PhotosService,
    private readonly statsService: StatsService,
    private readonly crmService: CrmService,
  ) {}

  @Get()
  @Roles('provider')
  @ApiOperation({ summary: "Get the caller's provider profile." })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  getMe(@CurrentUser() user: JwtPayload): Promise<ProviderResponse> {
    return this.providersService.getMe(user.sub);
  }

  @Patch()
  @Roles('provider')
  @ApiOperation({
    summary: 'Update profile fields (not the username — see POST /username).',
  })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  updateMe(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateProviderDto,
  ): Promise<ProviderResponse> {
    return this.providersService.updateMe(user.sub, dto);
  }

  @Post('username')
  @HttpCode(200)
  @Roles('provider')
  @ApiOperation({
    summary:
      'Set the public URL username exactly once (cannot be changed after).',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'USERNAME_RESERVED',
    'USERNAME_ALREADY_SET',
    'USERNAME_TAKEN',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  setUsername(
    @CurrentUser() user: JwtPayload,
    @Body() dto: SetUsernameDto,
  ): Promise<ProviderResponse> {
    return this.providersService.setUsername(user.sub, dto);
  }

  @Get('username/available')
  @Roles('provider')
  // Six times tighter than the controller's generous `api` tier (120/min).
  // "Is this username taken?" answered cheaply and repeatedly IS a provider
  // directory scrape — the endpoint necessarily discloses, for any string,
  // whether a provider owns it. 20/min is comfortably above a debounced
  // onboarding field and well below anything that enumerates usefully.
  @Throttle({ api: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Check whether a username is free, before trying to claim it.',
    description:
      'Runs the same three checks POST /username runs, in the same order, so the ' +
      'preview cannot disagree with the commit. Never 404s: an unusable name is a ' +
      '200 with `available: false` and a reason.',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'TOO_MANY_REQUESTS',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  checkUsername(
    @Query() query: UsernameAvailabilityQueryDto,
  ): Promise<UsernameAvailabilityResponse> {
    return this.providersService.checkUsernameAvailability(query.u);
  }

  @Get('agenda')
  @Roles('provider')
  @ApiOperation({
    summary: 'Reservations, working hours and exceptions for a date range.',
    description:
      'Unpaginated, so a busy month is never silently truncated. Bounded instead ' +
      'by range length: more than 62 days is DATE_OUT_OF_RANGE. Dates are Tehran ' +
      'calendar dates, inclusive at both ends.',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'DATE_OUT_OF_RANGE',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  getAgenda(
    @CurrentUser() user: JwtPayload,
    @Query() query: AgendaQueryDto,
  ): Promise<AgendaResponse> {
    return this.providersService.getAgenda(user.sub, query);
  }

  // ── CRM (B4/B5) ──────────────────────────────────────────────────────
  //
  // A provider's "clients" are an aggregate over reservations, not a table.
  // Both routes therefore scope to the caller inherently: a client the
  // provider has never served produces no aggregate and the detail route
  // 404s, so neither can be walked to enumerate the platform's clients.

  @Get('clients')
  @Roles('provider')
  @ApiOperation({
    summary: 'Your clients, with visit count, last visit, value and no-shows.',
    description:
      'Everyone who has ever booked with you and not abandoned the hold. ' +
      'Search matches name and phone; the phone is included because these ' +
      'are people you have already served.',
  })
  @ApiPaginatedResponse(ProviderClientResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listClients(
    @CurrentUser() user: JwtPayload,
    @Query() query: ListProviderClientsQueryDto,
  ): Promise<Paginated<ProviderClientResponse>> {
    return this.crmService.listClients(user.sub, query);
  }

  @Get('clients/:id')
  @Roles('provider')
  @ApiOperation({
    summary: 'One client: history, value, no-shows, credibility, roster.',
    description:
      'NOT_FOUND for anyone you have never served — including a client who ' +
      'exists on Vaghty but not with you. The credibility tier is ' +
      'platform-wide and is shown to explain their deposit floor; the counts ' +
      'behind it are another business’s record and are not exposed.',
  })
  @ApiOkResponse({ type: ProviderClientDetailResponse })
  @ApiErrorResponses('NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN')
  getClient(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<ProviderClientDetailResponse> {
    return this.crmService.getClient(user.sub, id);
  }

  // ── Analytics (B1/B2/B3) ─────────────────────────────────────────────
  //
  // All three share StatsRangeQueryDto's optional window, all three are
  // Redis-cached for 60 s inside StatsService, and all three aggregate in
  // Postgres. `from`/`to` are Tehran calendar dates and the window is
  // measured on the APPOINTMENT, not on when it was booked — a provider
  // asking about August means August's appointments.

  @Get('stats/summary')
  @Roles('provider')
  @ApiOperation({
    summary: 'Headline numbers for a date range: revenue, outcomes, mix.',
    description:
      'Defaults to the last 30 Tehran days. Rates are basis points (10000 = ' +
      '100%), and both share the `decidedBookings` denominator returned ' +
      'beside them — a rate without its denominator cannot distinguish a bad ' +
      'month from a quiet one.',
  })
  @ApiOkResponse({ type: StatsSummaryResponse })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'DATE_OUT_OF_RANGE',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  statsSummary(
    @CurrentUser() user: JwtPayload,
    @Query() query: StatsRangeQueryDto,
  ): Promise<StatsSummaryResponse> {
    return this.statsService.getSummary(user.sub, query);
  }

  @Get('stats/timeseries')
  @Roles('provider')
  @ApiOperation({
    summary: 'Bookings and revenue per day or per week, zero-filled.',
    description:
      'Every bucket in the range is present, including the empty ones. The ' +
      'chart never has to know the calendar, and it can never disagree with ' +
      'another screen about whether a gap means zero or means missing.',
  })
  @ApiOkResponse({ type: StatsTimeseriesResponse })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'DATE_OUT_OF_RANGE',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  statsTimeseries(
    @CurrentUser() user: JwtPayload,
    @Query() query: StatsTimeseriesQueryDto,
  ): Promise<StatsTimeseriesResponse> {
    return this.statsService.getTimeseries(user.sub, query);
  }

  @Get('stats/breakdown')
  @Roles('provider')
  @ApiOperation({
    summary: 'Top services, busiest hours, no-show rate, repeat-client share.',
    description:
      'Service revenue reads the line-item price SNAPSHOT, so raising your ' +
      'prices today does not restate last month. The hour histogram is all ' +
      '24 hours, densified.',
  })
  @ApiOkResponse({ type: StatsBreakdownResponse })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'DATE_OUT_OF_RANGE',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  statsBreakdown(
    @CurrentUser() user: JwtPayload,
    @Query() query: StatsRangeQueryDto,
  ): Promise<StatsBreakdownResponse> {
    return this.statsService.getBreakdown(user.sub, query);
  }

  @Post('photos')
  @Roles('provider')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload one portfolio photo (jpeg/png/webp, max 5 MB).',
  })
  @ApiErrorResponses(
    'PHOTO_LIMIT_REACHED',
    'FILE_TOO_LARGE',
    'INVALID_FILE_TYPE',
    'VALIDATION_ERROR',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  async uploadPhoto(
    @CurrentUser() user: JwtPayload,
    @Req() req: FastifyRequest,
  ): Promise<ProviderPhotoResponse> {
    const file = await req.file();
    if (!file) {
      throw new DomainException('VALIDATION_ERROR');
    }
    return this.photosService.upload(user.sub, file);
  }

  @Patch('photos/order')
  @Roles('provider')
  @ApiOperation({
    summary: 'Reorder the whole portfolio. Index 0 becomes the cover photo.',
    description:
      "The list must be exactly the provider's current photo set — every id, once " +
      'each, none foreign. Anything else is rejected whole; nothing is partially ' +
      'applied.',
  })
  @ApiErrorResponses(
    'PHOTO_ORDER_MISMATCH',
    'VALIDATION_ERROR',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  reorderPhotos(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ReorderPhotosDto,
  ): Promise<ProviderPhotoResponse[]> {
    return this.photosService.reorder(user.sub, dto.photoIds);
  }

  @Delete('photos/:photoId')
  @HttpCode(204)
  @Roles('provider')
  @ApiOperation({ summary: 'Remove a portfolio photo.' })
  @ApiErrorResponses('NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN')
  removePhoto(
    @CurrentUser() user: JwtPayload,
    @Param('photoId') photoId: string,
  ): Promise<void> {
    return this.photosService.remove(user.sub, photoId);
  }

  @Get('services')
  @Roles('provider')
  @ApiOperation({ summary: 'List own services (active and inactive).' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  listServices(@CurrentUser() user: JwtPayload): Promise<ServiceResponse[]> {
    return this.servicesService.list(user.sub);
  }

  @Post('services')
  @Roles('provider')
  @ApiOperation({ summary: 'Create a service.' })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  createService(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateServiceDto,
  ): Promise<ServiceResponse> {
    return this.servicesService.create(user.sub, dto);
  }

  @Patch('services/:id')
  @Roles('provider')
  @ApiOperation({
    summary: 'Update a service (never touches historical reservations).',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  updateService(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateServiceDto,
  ): Promise<ServiceResponse> {
    return this.servicesService.update(user.sub, id, dto);
  }

  @Delete('services/:id')
  @HttpCode(204)
  @Roles('provider')
  @ApiOperation({
    summary: 'Deactivate a service (soft delete — the row is kept forever).',
  })
  @ApiErrorResponses('NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN')
  deactivateService(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<void> {
    return this.servicesService.deactivate(user.sub, id);
  }

  @Get('working-hours')
  @Roles('provider')
  @ApiOperation({
    summary: 'Get the weekly working-hours template, grouped by day.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  getWorkingHours(
    @CurrentUser() user: JwtPayload,
  ): Promise<WorkingHoursDayResponse[]> {
    return this.workingHoursService.get(user.sub);
  }

  @Put('working-hours')
  @Roles('provider')
  @ApiOperation({
    summary: 'Bulk-replace the entire weekly working-hours template.',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'WORKING_HOURS_OVERLAP',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  putWorkingHours(
    @CurrentUser() user: JwtPayload,
    @Body() dto: PutWorkingHoursDto,
  ): Promise<PutWorkingHoursResponse> {
    return this.workingHoursService.put(user.sub, dto);
  }

  @Get('exceptions')
  @Roles('provider')
  @ApiOperation({ summary: 'List upcoming one-off schedule overrides.' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  listExceptions(
    @CurrentUser() user: JwtPayload,
  ): Promise<ExceptionResponse[]> {
    return this.exceptionsService.list(user.sub);
  }

  @Post('exceptions')
  @Roles('provider')
  @ApiOperation({
    summary: 'Add a day-off or custom-block override for a specific date.',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'EXCEPTION_IN_PAST',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  createException(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateExceptionDto,
  ): Promise<CreateExceptionResponse> {
    return this.exceptionsService.create(user.sub, dto);
  }

  @Delete('exceptions/:id')
  @HttpCode(204)
  @Roles('provider')
  @ApiOperation({ summary: 'Remove a schedule override.' })
  @ApiErrorResponses('NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN')
  removeException(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<void> {
    return this.exceptionsService.remove(user.sub, id);
  }

  @Get('reservations')
  @Roles('provider')
  @ApiOperation({
    summary: 'Paginated reservation calendar for the caller.',
  })
  @ApiPaginatedResponse(ProviderReservationResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listReservations(
    @CurrentUser() user: JwtPayload,
    @Query() query: ListProviderReservationsQueryDto,
  ): Promise<Paginated<ProviderReservationResponse>> {
    return this.providersService.listReservations(user.sub, query);
  }
}
