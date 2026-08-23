import { Body, Controller, Get, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { ClientsService } from './clients.service';
import { UpdateClientDto } from './dto/update-client.dto';
import { ClientResponse } from './dto/client.response';
import { ClientReservationResponse } from './dto/client-reservation.response';
import { ListClientReservationsQueryDto } from './dto/list-client-reservations.query';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { Paginated } from '../../common/dto/paginated.response';
import { CredibilityResponse } from '../credibility/dto/credibility.response';

/**
 * The client-facing profile + reservation-history surface. Every route is
 * client-only. `@Roles('client')` is applied per-method, not at class
 * level, as a matter of convention across every controller in this
 * codebase — RolesGuard reads `@Roles()` via `getAllAndOverride([handler,
 * class])`, so a class-level `@Roles()` would work too, but per-method
 * keeps the required role visible right next to each handler. Zero business
 * logic here: each handler validates via a DTO and delegates to ClientsService.
 * ApiThrottlerGuard applies the generous 'api' catch-all tier (Phase 16 —
 * this controller had zero rate limiting before); the other three named
 * tiers ('default', 'public', 'paymentCallback') don't apply here, so the
 * class skips them uniformly.
 */
@ApiTags('clients')
@ApiBearerAuth()
@Controller('clients')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get('me')
  @Roles('client')
  @ApiOperation({ summary: "Get the caller's client profile." })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  getMe(@CurrentUser() user: JwtPayload): Promise<ClientResponse> {
    return this.clientsService.getMe(user.sub);
  }

  @Get('me/credibility')
  @Roles('client')
  @ApiOperation({
    summary:
      'Your own booking-reliability record: tier, the deposit floor it ' +
      'carries, the counts behind it, and when the oldest strike ages out.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  getMyCredibility(@CurrentUser() user: JwtPayload): Promise<CredibilityResponse> {
    return this.clientsService.getMyCredibility(user.sub);
  }

  @Patch('me')
  @Roles('client')
  @ApiOperation({
    summary: "Update the caller's name and/or preferred language.",
  })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  updateMe(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateClientDto,
  ): Promise<ClientResponse> {
    return this.clientsService.updateMe(user.sub, dto);
  }

  @Get('me/reservations')
  @Roles('client')
  @ApiOperation({
    summary: 'Paginated reservation history for the caller, newest first.',
  })
  @ApiPaginatedResponse(ClientReservationResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listReservations(
    @CurrentUser() user: JwtPayload,
    @Query() query: ListClientReservationsQueryDto,
  ): Promise<Paginated<ClientReservationResponse>> {
    return this.clientsService.listReservations(user.sub, query);
  }
}
