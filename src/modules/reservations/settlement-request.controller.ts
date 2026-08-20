import { Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { SettlementRequestService } from './settlement-request.service';
import { PaymentsService } from '../payments/payments.service';
import { ReservationRepository } from './repositories/reservation.repository';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { DomainException } from '../../common/exceptions/domain.exception';
import { SettlementRequestResponse } from './dto/settlement-request.response';

/**
 * «درخواست تسویه» — settling the balance a client still owes after their
 * deposit.
 *
 * Two routes for the provider (ask in the app, or record that cash changed
 * hands) and one for the client (pay). The online path is the one worth
 * nudging people towards: it is the only version where Vaghty learns the real
 * GMV rather than taking the salon's word for it
 * (docs/سند-مدل-درآمدی-Vaghty.md §2.3).
 */
@ApiTags('reservations')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class SettlementRequestController {
  constructor(
    private readonly settlementRequests: SettlementRequestService,
    private readonly payments: PaymentsService,
    private readonly reservations: ReservationRepository,
  ) {}

  @Post('providers/me/reservations/:id/request-settlement')
  @Roles('provider')
  @ApiOperation({
    summary: 'Ask the client to pay their remaining balance in the app.',
    description:
      'Sends them a pay link. Tapping twice re-surfaces the existing live ' +
      'request rather than creating a second payable link.',
  })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'REMAINDER_NOT_DUE',
    'REMAINDER_ALREADY_SETTLED',
    'INVALID_STATE_TRANSITION',
  )
  async request(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<SettlementRequestResponse> {
    const created = await this.settlementRequests.request(id, user.sub);
    return SettlementRequestResponse.fromEntity(created);
  }

  @Post('providers/me/reservations/:id/mark-settled-offline')
  @Roles('provider')
  @ApiOperation({
    summary: 'Record that the balance was paid in cash at the chair.',
    description:
      'Moves no money — none reached the platform. Recorded so GMV stays ' +
      'visible, and flagged as provider-asserted because nothing was verified.',
  })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'REMAINDER_NOT_DUE',
    'REMAINDER_ALREADY_SETTLED',
  )
  async markOffline(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<void> {
    await this.settlementRequests.markSettledOffline(id, user.sub);
  }

  @Get('settlement-requests/:id')
  @Roles('client')
  @ApiOperation({ summary: 'What you are being asked to pay, and by whom.' })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'SETTLEMENT_REQUEST_EXPIRED',
    'REMAINDER_ALREADY_SETTLED',
  )
  async show(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<SettlementRequestResponse> {
    const request = await this.settlementRequests.findPayable(id);
    await this.assertOwnedByClient(request.reservationId, user.sub);
    return SettlementRequestResponse.fromEntity(request);
  }

  @Post('settlement-requests/:id/pay')
  @Roles('client')
  @ApiOperation({ summary: 'Open checkout for your remaining balance.' })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'SETTLEMENT_REQUEST_EXPIRED',
    'REMAINDER_ALREADY_SETTLED',
    'PAYMENTS_DISABLED',
  )
  async pay(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<{ redirectUrl: string }> {
    const request = await this.settlementRequests.findPayable(id);
    await this.assertOwnedByClient(request.reservationId, user.sub);
    return this.payments.createRemainderSession({
      reservationId: request.reservationId,
      settlementRequestId: request.id,
      amountRial: request.amountRial,
    });
  }

  /**
   * A pay link is a bearer-ish URL, so ownership is checked server-side:
   * knowing the id must not be enough to pay — or to read — someone else's
   * balance.
   */
  private async assertOwnedByClient(
    reservationId: string,
    clientId: string,
  ): Promise<void> {
    const reservation = await this.reservations.findById(reservationId);
    if (!reservation || reservation.clientId !== clientId) {
      throw new DomainException('FORBIDDEN_NOT_OWNER');
    }
  }
}
