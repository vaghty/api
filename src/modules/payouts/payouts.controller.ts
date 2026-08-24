import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PayoutsService } from './payouts.service';
import { PayoutPeriodDto } from './dto/payout-period.dto';
import { ListAdminPayoutsQueryDto } from './dto/list-admin-payouts.query';
import { PayoutResponse } from './dto/payout.response';
import { AdminPayoutResponse } from './dto/admin-payout.response';
import { EarningsResponse } from './dto/earnings.response';
import { EarningsService } from './earnings.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { PaginationQueryDto } from '../../common/dto/pagination.query';
import { Paginated } from '../../common/dto/paginated.response';

/**
 * The payout HTTP surface (docs/roadmap.md §14.2): a provider's own payout
 * history plus the admin's aggregation-preview/run/mark-paid trio. One
 * controller serves both URL families (`providers/me/payouts` and
 * `admin/payouts*`) since both are thin wrappers over the same
 * PayoutsService — routes are full literal per-method paths rather than a
 * single class-level prefix, mirroring how ReservationsController mixes
 * client- and provider-only routes under per-method @Roles() instead of a
 * class-level one. Zero business logic here: every handler delegates to
 * exactly one service method. ApiThrottlerGuard applies the generous 'api'
 * catch-all tier (Phase 16 — this controller had zero rate limiting before);
 * the other three named tiers don't apply here, so the class skips them
 * uniformly.
 */
@ApiTags('payouts')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class PayoutsController {
  constructor(
    private readonly payoutsService: PayoutsService,
    private readonly earningsService: EarningsService,
  ) {}

  @Get('providers/me/earnings')
  @Roles('provider')
  @ApiOperation({
    summary: 'Own money position: pending, available, paid out, lifetime.',
    description:
      'Sourced from the ledger and the payouts table, never from a ' +
      'reservation aggregation — the Generation-2 version filtered on a ' +
      'column nothing ever wrote and returned zero, silently, forever.',
  })
  @ApiOkResponse({ type: EarningsResponse })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  earnings(@CurrentUser() user: JwtPayload): Promise<EarningsResponse> {
    return this.earningsService.getForProvider(user.sub);
  }

  @Get('providers/me/payouts')
  @Roles('provider')
  @ApiOperation({ summary: 'Own payout history with line items.' })
  @ApiPaginatedResponse(PayoutResponse)
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  listOwn(
    @CurrentUser() user: JwtPayload,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<PayoutResponse>> {
    return this.payoutsService.listForProvider(
      user.sub,
      query.page,
      query.limit,
    );
  }

  @Get('admin/payouts')
  @Roles('admin')
  @ApiOperation({
    summary: "Preview a period's payouts, optionally filtered by status.",
  })
  @ApiOkResponse({ type: [AdminPayoutResponse] })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  previewByPeriod(
    @Query() query: ListAdminPayoutsQueryDto,
  ): Promise<AdminPayoutResponse[]> {
    return this.payoutsService.previewByPeriod(
      query.periodStart,
      query.periodEnd,
      query.status,
    );
  }

  @Post('admin/payouts/run')
  @HttpCode(200)
  @Roles('admin')
  @ApiOperation({
    summary: 'Run the payout aggregation for an explicit period on demand.',
  })
  @ApiOkResponse({ type: [AdminPayoutResponse] })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  runAdHoc(@Body() dto: PayoutPeriodDto): Promise<AdminPayoutResponse[]> {
    return this.payoutsService.runAdHoc(dto.periodStart, dto.periodEnd);
  }

  @Post('admin/payouts/:id/mark-paid')
  @HttpCode(200)
  @Roles('admin')
  @ApiOperation({
    summary:
      'Record a payout as paid after the manual bank transfer; notifies the provider.',
  })
  @ApiOkResponse({ type: AdminPayoutResponse })
  @ApiErrorResponses('NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN')
  markPaid(@Param('id') id: string): Promise<AdminPayoutResponse> {
    return this.payoutsService.markPaid(id);
  }
}
