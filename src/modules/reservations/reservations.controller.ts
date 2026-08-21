import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { ReservationsService } from './reservations.service';
import { Reservation } from './entities/reservation.entity';
import { CreateReservationDto } from './dto/create-reservation.dto';
import { CreateReservationResponse } from './dto/create-reservation.response';
import { ConfirmReservationResponse } from './dto/confirm-reservation.response';
import { RescheduleReservationDto } from './dto/reschedule-reservation.dto';
import { RecordOutcomeDto } from './dto/record-outcome.dto';
import { DisputeReservationDto } from './dto/dispute-reservation.dto';
import { DisputeResponse } from './dto/dispute.response';
import { ReservationDetailResponse } from './dto/reservation-detail.response';
import { CancellationPreviewResponse } from './dto/cancellation-preview.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { OwnershipGuard } from '../../common/guards/ownership.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CheckOwnership } from '../../common/decorators/check-ownership.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

/**
 * The reservation lifecycle's HTTP surface (docs/roadmap.md §11.3/§11.4).
 * Authorized roles differ per endpoint (client-only, provider-only, or
 * either), so @Roles is applied per method rather than at class level.
 * OwnershipGuard is a documented no-op on any handler without
 * @CheckOwnership metadata (POST / has none), so it's safe to apply
 * uniformly here rather than per-method. Zero business logic: every handler
 * validates via a DTO/param and delegates to exactly one service method.
 * ApiThrottlerGuard applies the generous 'api' catch-all tier (Phase 16 —
 * this controller had zero rate limiting before); the other three named
 * tiers don't apply here, so the class skips them uniformly.
 */
@ApiTags('reservations')
@ApiBearerAuth()
@Controller('reservations')
@UseGuards(JwtAuthGuard, RolesGuard, OwnershipGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class ReservationsController {
  constructor(private readonly reservationsService: ReservationsService) {}

  @Post()
  @Roles('client')
  @ApiOperation({ summary: 'Hold a slot for one or more services.' })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'PROVIDER_NOT_FOUND',
    'SERVICE_NOT_AVAILABLE',
    'SLOT_UNAVAILABLE',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  createHold(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateReservationDto,
  ): Promise<CreateReservationResponse> {
    return this.reservationsService.createHold(user.sub, dto);
  }

  @Get(':id')
  @Roles('client', 'provider')
  @CheckOwnership({
    entity: Reservation,
    ownerFields: { client: 'clientId', provider: 'providerId' },
  })
  @ApiOperation({ summary: 'Reservation detail.' })
  @ApiErrorResponses(
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  getById(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<ReservationDetailResponse> {
    // OwnershipGuard has already proven this caller owns the row (or is an
    // admin); the role only decides how much of the money block to serialise.
    return this.reservationsService.getById(id, user.role);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @Roles('client')
  @CheckOwnership({ entity: Reservation, ownerFields: { client: 'clientId' } })
  @ApiOperation({ summary: 'Start payment for a held reservation.' })
  @ApiErrorResponses(
    'HOLD_EXPIRED',
    'INVALID_STATE_TRANSITION',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  confirm(@Param('id') id: string): Promise<ConfirmReservationResponse> {
    return this.reservationsService.confirm(id);
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles('client')
  @CheckOwnership({ entity: Reservation, ownerFields: { client: 'clientId' } })
  @ApiOperation({ summary: 'Release a still-held reservation early.' })
  @ApiErrorResponses(
    'INVALID_STATE_TRANSITION',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  releaseHold(@Param('id') id: string): Promise<void> {
    return this.reservationsService.releaseHold(id);
  }

  @Get(':id/cancellation-preview')
  @Roles('client', 'provider')
  @CheckOwnership({
    entity: Reservation,
    ownerFields: { client: 'clientId', provider: 'providerId' },
  })
  @ApiOperation({
    summary:
      'What cancelling right now would cost. Moves no money and changes ' +
      'nothing — the priced confirmation a UI must show instead of a blocked ' +
      'button, since a client may always cancel and the tier decides the price.',
  })
  @ApiErrorResponses(
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  previewCancellation(
    @Param('id') id: string,
  ): Promise<CancellationPreviewResponse> {
    return this.reservationsService.previewCancellation(id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles('client', 'provider')
  @CheckOwnership({
    entity: Reservation,
    ownerFields: { client: 'clientId', provider: 'providerId' },
  })
  @ApiOperation({
    summary: 'Cancel a confirmed reservation.',
    description:
      'Always permitted — there is no cutoff. How close the cancellation is ' +
      'to the appointment decides what it costs, not whether it is allowed ' +
      '(docs/سند-مدل-درآمدی-Vaghty.md §4.2). Reschedule still has a window.',
  })
  @ApiErrorResponses(
    'INVALID_STATE_TRANSITION',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  cancel(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<void> {
    return this.reservationsService.cancel(
      id,
      user.role as 'client' | 'provider',
    );
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @Roles('client')
  @CheckOwnership({ entity: Reservation, ownerFields: { client: 'clientId' } })
  @ApiOperation({
    summary: 'Reschedule a confirmed reservation to a new time.',
  })
  @ApiErrorResponses(
    'CANCEL_WINDOW_CLOSED',
    'SERVICE_NOT_AVAILABLE',
    'RESCHEDULE_PRICE_MISMATCH',
    'SLOT_UNAVAILABLE',
    'INVALID_STATE_TRANSITION',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  reschedule(
    @Param('id') id: string,
    @Body() dto: RescheduleReservationDto,
  ): Promise<ReservationDetailResponse> {
    return this.reservationsService.reschedule(id, dto);
  }

  @Patch(':id/outcome')
  @Roles('provider')
  @CheckOwnership({
    entity: Reservation,
    ownerFields: { provider: 'providerId' },
  })
  @ApiOperation({
    summary: 'Record the visit outcome after the appointment ends.',
  })
  @ApiErrorResponses(
    'OUTCOME_TOO_EARLY',
    'OUTCOME_WINDOW_CLOSED',
    'INVALID_STATE_TRANSITION',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  recordOutcome(
    @Param('id') id: string,
    @Body() dto: RecordOutcomeDto,
  ): Promise<ReservationDetailResponse> {
    return this.reservationsService.recordOutcome(id, dto.outcome);
  }

  @Post(':id/dispute')
  @Roles('client')
  @CheckOwnership({ entity: Reservation, ownerFields: { client: 'clientId' } })
  @ApiOperation({ summary: 'Dispute a no-show mark.' })
  @ApiErrorResponses(
    'DISPUTE_NOT_ALLOWED',
    'DISPUTE_ALREADY_EXISTS',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  fileDispute(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: DisputeReservationDto,
  ): Promise<DisputeResponse> {
    return this.reservationsService.fileDispute(user.sub, id, dto.reason);
  }

  @Post(':id/report-provider-no-show')
  @HttpCode(200)
  @Roles('client')
  @CheckOwnership({ entity: Reservation, ownerFields: { client: 'clientId' } })
  @ApiOperation({
    summary: 'Client self-report: the provider did not show up.',
  })
  @ApiErrorResponses(
    'OUTCOME_TOO_EARLY',
    'INVALID_STATE_TRANSITION',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'FORBIDDEN_NOT_OWNER',
  )
  reportProviderNoShow(@Param('id') id: string): Promise<void> {
    return this.reservationsService.reportProviderNoShow(id);
  }
}
