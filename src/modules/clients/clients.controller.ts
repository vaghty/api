import { Body, Controller, Get, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClientsService } from './clients.service';
import { UpdateClientDto } from './dto/update-client.dto';
import { ClientResponse } from './dto/client.response';
import { ClientReservationResponse } from './dto/client-reservation.response';
import { ListClientReservationsQueryDto } from './dto/list-client-reservations.query';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { Paginated } from '../../common/dto/paginated.response';

/**
 * The client-facing profile + reservation-history surface. Every route is
 * client-only. `@Roles('client')` is applied per-method, not at class
 * level: RolesGuard (src/common/guards/roles.guard.ts) reads its metadata
 * via `reflector.get('roles', context.getHandler())` — handler-only, not
 * `getAllAndOverride` with the class — so a class-level `@Roles()` is
 * silently ignored and every route falls through to "no role requirement"
 * for any authenticated caller, regardless of role. Zero business logic
 * here: each handler validates via a DTO and delegates to ClientsService.
 */
@ApiTags('clients')
@ApiBearerAuth()
@Controller('clients')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get('me')
  @Roles('client')
  @ApiOperation({ summary: "Get the caller's client profile." })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  getMe(@CurrentUser() user: JwtPayload): Promise<ClientResponse> {
    return this.clientsService.getMe(user.sub);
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
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listReservations(
    @CurrentUser() user: JwtPayload,
    @Query() query: ListClientReservationsQueryDto,
  ): Promise<Paginated<ClientReservationResponse>> {
    return this.clientsService.listReservations(user.sub, query);
  }
}
