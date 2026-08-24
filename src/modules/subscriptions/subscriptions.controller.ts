import { Body, Controller, Delete, Get, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SubscriptionsService } from './subscriptions.service';
import { CreditsService } from './credits.service';
import { SubscribeDto } from './dto/subscribe.dto';
import {
  CreditBalancesResponse,
  OkResponse,
  SubscribeResponse,
  SubscriptionPlanResponse,
  SubscriptionPlansResponse,
  SubscriptionResponse,
} from './dto/subscription.response';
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
 * The flagged routes answer FEATURE_DISABLED (501) while the flag is off,
 * rather than 404 — "built but not switched on here" is a different fact from
 * "no such endpoint", and the client team needs to tell them apart.
 *
 * TWO ROUTES ARE DELIBERATELY EXEMPT, and the difference was verified against
 * the running API rather than assumed from this comment, which used to claim
 * "every route":
 *
 * - `GET subscription` answers 200 with `planCode: 'free'`. Every provider has
 *   a plan, and free is the true answer whether or not the plan engine is
 *   switched on; 501 here would mean the panel could not state a fact that is
 *   not in question.
 * - `GET credits` is not flagged at all. Credits can be granted by an admin or
 *   bought outright, so a free-plan provider may hold a real balance, and
 *   hiding it behind the subscription flag would hide money.
 *
 * So a client detecting "is this feature on" must read it from `plans` or a
 * write, never from `current`.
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
  @ApiOkResponse({ type: SubscriptionResponse })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'FEATURE_DISABLED')
  async current(
    @CurrentUser() user: JwtPayload,
  ): Promise<SubscriptionResponse> {
    return SubscriptionResponse.fromEntity(
      await this.subscriptions.get(user.sub),
    );
  }

  @Get('subscription/plans')
  @Roles('provider')
  @ApiOperation({ summary: 'Plans available to subscribe to.' })
  @ApiOkResponse({ type: SubscriptionPlansResponse })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN', 'FEATURE_DISABLED')
  async plans(): Promise<SubscriptionPlansResponse> {
    const plans = await this.subscriptions.listPlans();
    return { plans: plans.map((plan) => SubscriptionPlanResponse.fromEntity(plan)) };
  }

  @Post('subscription')
  @Roles('provider')
  @ApiOperation({
    summary: 'Move onto a plan, charging the first period to the wallet.',
  })
  @ApiOkResponse({ type: SubscribeResponse })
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
  ): Promise<SubscribeResponse> {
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
  @ApiOkResponse({ type: OkResponse })
  async cancel(@CurrentUser() user: JwtPayload): Promise<OkResponse> {
    await this.subscriptions.cancel(user.sub);
    return { ok: true };
  }

  @Get('credits')
  @Roles('provider')
  @ApiOperation({ summary: 'SMS and visibility credit balances.' })
  @ApiOkResponse({ type: CreditBalancesResponse })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async balances(
    @CurrentUser() user: JwtPayload,
  ): Promise<CreditBalancesResponse> {
    const [sms, visibility] = await Promise.all([
      this.credits.balance(user.sub, CreditKind.SMS),
      this.credits.balance(user.sub, CreditKind.VISIBILITY),
    ]);
    return { sms, visibility };
  }
}
