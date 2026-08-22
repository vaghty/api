import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { ReservationsService } from './reservations.service';
import { CreateWalkInDto } from './dto/create-walk-in.dto';
import { CreateReservationResponse } from './dto/create-reservation.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

/**
 * B9 — `POST /providers/me/reservations`, the walk-in.
 *
 * Its own controller rather than a method on ReservationsController, because
 * the URL family is the provider's own resources and not `/reservations`, and
 * rather than a method on ProvidersController, because the logic is
 * ReservationsService's and reaching it from there would mean a forwardRef'd
 * service injection across a module cycle to save one file. Full-literal
 * paths under another module's URL family are the established shape here —
 * PayoutsController and WalletController both do it.
 *
 * Ownership is inherent: the provider is the JWT subject and there is no
 * route parameter naming one, so there is nothing for OwnershipGuard to
 * check. Services are resolved with `findActiveOwnedByIds(ids, providerId)`,
 * so a provider cannot record a booking for another provider's service.
 */
@ApiTags('reservations')
@ApiBearerAuth()
@Controller('providers/me/reservations')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class WalkInController {
  constructor(private readonly reservations: ReservationsService) {}

  @Post()
  @Roles('provider')
  @ApiOperation({
    summary: 'Record a walk-in: a booking you took at the door.',
    description:
      'Created already confirmed — there is no checkout to wait for. No ' +
      'deposit is taken, no guarantee fee is charged, and no commission is ' +
      'owed: Vaghty did not find this client for you. The appointment still ' +
      'cannot overlap an existing booking, and the client is matched to (or ' +
      'created from) the phone number you give, so the visit joins their ' +
      'history. Neither they nor you are texted about it.',
  })
  @ApiCreatedResponse({ type: CreateReservationResponse })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'SERVICE_NOT_AVAILABLE',
    'SLOT_UNAVAILABLE',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateWalkInDto,
  ): Promise<CreateReservationResponse> {
    return this.reservations.createWalkIn(user.sub, dto);
  }
}
