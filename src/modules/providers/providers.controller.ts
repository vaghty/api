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
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { ProvidersService } from './providers.service';
import { ServicesService } from './services.service';
import { WorkingHoursService } from './working-hours.service';
import { ExceptionsService } from './exceptions.service';
import { PhotosService } from './photos.service';
import { UpdateProviderDto } from './dto/update-provider.dto';
import { SetUsernameDto } from './dto/set-username.dto';
import { CreateServiceDto } from './dto/create-service.dto';
import { UpdateServiceDto } from './dto/update-service.dto';
import { PutWorkingHoursDto } from './dto/put-working-hours.dto';
import { CreateExceptionDto } from './dto/create-exception.dto';
import { ListProviderReservationsQueryDto } from './dto/list-provider-reservations.query';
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
