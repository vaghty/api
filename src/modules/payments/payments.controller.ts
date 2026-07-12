import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  Redirect,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PaymentsService } from './payments.service';
import { PaymentCallbackQueryDto } from './dto/payment-callback.query';
import { PaymentResponse } from './dto/payment.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { PublicThrottlerGuard } from '../../common/guards/public-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';

/**
 * Payment resources: the gateway's public callback target, and an
 * authenticated status lookup. No class-level guards — the two route groups
 * have opposite auth requirements, unlike every other controller in this app.
 * Zero business logic here (§C.1): both handlers validate via a DTO/param and
 * delegate to exactly one PaymentsService method.
 */
@ApiTags('payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  /**
   * The gateway's redirect/callback target (docs/tech.md §5 lists POST; the
   * real Zarinpal flow — and MockPaymentProvider's own redirect — is a GET
   * with query params, so both are wired to the identical service call).
   * Publicly reachable and rate-limited like /public/*, but never trusted
   * directly: PaymentsService.handleCallback always re-verifies
   * server-to-server before confirming anything.
   */
  @Get('callback/:gateway')
  @Redirect()
  @UseGuards(PublicThrottlerGuard)
  @SkipThrottle({ default: true })
  @ApiOperation({
    summary:
      'Gateway redirect target after checkout. Never trusted directly — always re-verified server-to-server before a reservation is confirmed.',
  })
  async callbackGet(
    @Param('gateway') gateway: string,
    @Query() query: PaymentCallbackQueryDto,
  ): Promise<{ url: string }> {
    const url = await this.paymentsService.handleCallback(
      gateway,
      query.Authority,
      query.Status,
    );
    return { url };
  }

  @Post('callback/:gateway')
  @Redirect()
  @UseGuards(PublicThrottlerGuard)
  @SkipThrottle({ default: true })
  @ApiOperation({
    summary:
      'POST alias of the callback above, for gateways that redirect via POST.',
  })
  async callbackPost(
    @Param('gateway') gateway: string,
    @Query() query: PaymentCallbackQueryDto,
  ): Promise<{ url: string }> {
    return this.callbackGet(gateway, query);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('client', 'provider', 'admin')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Payment status lookup — owner (via the reservation) or admin.',
  })
  @ApiErrorResponses('NOT_FOUND', 'FORBIDDEN_NOT_OWNER', 'UNAUTHORIZED')
  getById(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<PaymentResponse> {
    return this.paymentsService.getById(id, user);
  }
}
