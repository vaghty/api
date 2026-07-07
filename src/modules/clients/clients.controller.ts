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
 * client-only, so the guard/role wiring sits once at class level rather than
 * repeated per method — this is the first controller in the codebase to
 * combine RolesGuard with @Roles(), and the pattern later self-service
 * controllers (providers, reservations) should copy. Zero business logic
 * here: each handler validates via a DTO and delegates to ClientsService.
 */
@ApiTags('clients')
@ApiBearerAuth()
@Controller('clients')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('client')
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get('me')
  @ApiOperation({ summary: "Get the caller's client profile." })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  getMe(@CurrentUser() user: JwtPayload): Promise<ClientResponse> {
    return this.clientsService.getMe(user.sub);
  }

  @Patch('me')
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
