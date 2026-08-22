import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Redirect,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PaymentsService } from './payments.service';
import {
  PaymentCallbackQueryDto,
  callbackReference,
  callbackStatus,
} from './dto/payment-callback.query';
import { VerifyPaymentDto } from './dto/verify-payment.dto';
import { VerifyPaymentResponse } from './dto/verify-payment.response';
import { PaymentResponse } from './dto/payment.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { PaymentCallbackThrottlerGuard } from '../../common/guards/payment-callback-throttler.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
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
  @UseGuards(PaymentCallbackThrottlerGuard)
  @SkipThrottle({ default: true, public: true, api: true })
  @ApiOperation({
    summary:
      'Gateway redirect target after checkout. Never trusted directly — always re-verified server-to-server before a reservation is confirmed.',
  })
  @ApiResponse({
    status: 302,
    description:
      'Redirects to FRONTEND_PAYMENT_SUCCESS_URL or FRONTEND_PAYMENT_FAILURE_URL depending on verification outcome. This handler always redirects — it never returns the { error } envelope, even on failure.',
  })
  async callbackGet(
    @Param('gateway') gateway: string,
    @Query() query: PaymentCallbackQueryDto,
  ): Promise<{ url: string }> {
    const url = await this.paymentsService.handleCallback(
      gateway,
      callbackReference(query),
      callbackStatus(query),
    );
    return { url };
  }

  @Post('callback/:gateway')
  @Redirect()
  @UseGuards(PaymentCallbackThrottlerGuard)
  @SkipThrottle({ default: true, public: true, api: true })
  @ApiOperation({
    summary:
      'POST alias of the callback above, for gateways that redirect via POST.',
  })
  @ApiResponse({
    status: 302,
    description:
      'Redirects to FRONTEND_PAYMENT_SUCCESS_URL or FRONTEND_PAYMENT_FAILURE_URL depending on verification outcome. This handler always redirects — it never returns the { error } envelope, even on failure.',
  })
  async callbackPost(
    @Param('gateway') gateway: string,
    @Query() query: PaymentCallbackQueryDto,
  ): Promise<{ url: string }> {
    return this.callbackGet(gateway, query);
  }

  /**
   * Server-to-server verification, asked for by the frontend's callback page.
   *
   * ── THE FLOW THIS COMPLETES ───────────────────────────────────────────
   *
   * Vandar returns the payer to `callback_url`, which must be on the domain
   * registered with them — `https://vaghty.com/payment/callback`. That page
   * shows the payer something immediately, then calls this endpoint with the
   * token it was handed. Money moves here, on the server, against the
   * gateway's own API; the redirect itself moves nothing
   * (docs/vandar.md §4.2).
   *
   * ── WHY THIS IS PUBLIC ────────────────────────────────────────────────
   *
   * The payer may not have a live session when they come back — Vandar's
   * return can land in a different browser context than the one that started
   * checkout, which is exactly the case iOS produces for an installed PWA.
   * Requiring a bearer token here would strand the very payers whose money has
   * already moved.
   *
   * It is safe because the token is not a capability: it names a payment we
   * created, and the only reachable side effect is asking the gateway what
   * happened to that payment and recording the true answer. Someone replaying
   * a token achieves what a page refresh achieves — an idempotent no-op. The
   * response deliberately carries no client identity, only the booking id the
   * page needs to render itself.
   *
   * Rate-limited on the payment-callback tier for the same reason the redirect
   * target is: it is an unauthenticated endpoint that makes an outbound call.
   */
  // Mirrors the callback route's shape so the two transports are visibly
  // the same flow. The segment is informational — the bound gateway is a
  // singleton — but it keeps the log line and the URL agreeing.
  @Post('verify/:gateway')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PaymentCallbackThrottlerGuard)
  @SkipThrottle({ default: true, public: true, api: true })
  @ApiOperation({
    summary:
      "Verify a returning payer's gateway token, server-to-server. Public: " +
      'the payer may have no session when the gateway returns them.',
  })
  @ApiOkResponse({ type: VerifyPaymentResponse })
  async verify(
    @Param('gateway') gateway: string,
    @Body() body: VerifyPaymentDto,
  ): Promise<VerifyPaymentResponse> {
    const outcome = await this.paymentsService.settleCallback(
      gateway,
      body.token,
      body.paymentStatus ?? 'OK',
    );
    return VerifyPaymentResponse.from(outcome);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
  @SkipThrottle({ default: true, public: true, paymentCallback: true })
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
