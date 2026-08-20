import { Body, Controller, Delete, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SubscriptionsService } from './subscriptions.service';
import { CreditsService } from './credits.service';
import { SubscribeDto } from './dto/subscribe.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { CreditKind } from '../../common/enums';

/**
 * A provider's own plan and credit balances.
 *
 * Every route answers FEATURE_DISABLED (501) while the flag is off, rather
 * than 404 — "built but not switched on here" is a different fact from "no
 * such endpoint", and the client team needs to tell them apart.
 */
@ApiTags('providers')
@ApiBearerAuth()
@Controller('providers/me')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
export class SubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly credits: CreditsService,
  ) {}

  @Get('subscription')
  @Roles('provider')
  @ApiOperation({ summary: 'The provider’s current plan and period.' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'FEATURE_DISABLED')
  async current(@CurrentUser() user: JwtPayload): Promise<unknown> {
    const subscription = await this.subscriptions.get(user.sub);
    return {
      planCode: subscription?.planCode ?? 'free',
      status: subscription?.status ?? null,
      periodEnd: subscription?.periodEnd?.toISOString() ?? null,
      autoRenew: subscription?.autoRenew ?? false,
    };
  }

  @Get('subscription/plans')
  @Roles('provider')
  @ApiOperation({ summary: 'Plans available to subscribe to.' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'FEATURE_DISABLED')
  plans(): Promise<unknown> {
    return this.subscriptions.listPlans();
  }

  @Post('subscription')
  @Roles('provider')
  @ApiOperation({
    summary: 'Move onto a plan, charging the first period to the wallet.',
  })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'INSUFFICIENT_WALLET_BALANCE',
    'FEATURE_DISABLED',
  )
  async subscribe(
    @CurrentUser() user: JwtPayload,
    @Body() dto: SubscribeDto,
  ): Promise<unknown> {
    const saved = await this.subscriptions.subscribe(user.sub, dto.planCode);
    return {
      planCode: saved.planCode,
      periodEnd: saved.periodEnd.toISOString(),
    };
  }

  @Delete('subscription')
  @Roles('provider')
  @ApiOperation({
    summary: 'Stop auto-renewal. The current period is honoured to its end.',
  })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'FEATURE_DISABLED',
  )
  async cancel(@CurrentUser() user: JwtPayload): Promise<{ ok: true }> {
    await this.subscriptions.cancel(user.sub);
    return { ok: true };
  }

  @Get('credits')
  @Roles('provider')
  @ApiOperation({ summary: 'SMS and visibility credit balances.' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async balances(
    @CurrentUser() user: JwtPayload,
  ): Promise<{ sms: number; visibility: number }> {
    const [sms, visibility] = await Promise.all([
      this.credits.balance(user.sub, CreditKind.SMS),
      this.credits.balance(user.sub, CreditKind.VISIBILITY),
    ]);
    return { sms, visibility };
  }
}
