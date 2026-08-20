import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AdminService } from './admin.service';
import { RefundService } from '../payments/refund.service';
import { RefundPaymentDto } from './dto/refund-payment.dto';
import { MetricsService } from './metrics.service';
import { ListAdminProvidersQueryDto } from './dto/list-admin-providers.query';
import { ListAdminReservationsQueryDto } from './dto/list-admin-reservations.query';
import { ListAdminPaymentsQueryDto } from './dto/list-admin-payments.query';
import { ResolveDisputeDto } from './dto/resolve-dispute.dto';
import { AdminMetricsQueryDto } from './dto/admin-metrics.query';
import { AdminProviderResponse } from './dto/admin-provider.response';
import { AdminReservationResponse } from './dto/admin-reservation.response';
import { AdminDisputeResponse } from './dto/admin-dispute.response';
import { AdminMetricsResponse } from './dto/admin-metrics.response';
import { PaymentResponse } from '../payments/dto/payment.response';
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
 * The entire V1 admin panel API (docs/roadmap.md §15): provider
 * approve/suspend, dispute resolution, read-only reservation/payment
 * oversight, and KPI metrics. There is no admin UI in this repo — these
 * endpoints plus Swagger ARE the panel. `@Roles('admin')` is applied
 * per-method, not at class level, as a matter of convention across every
 * controller in this codebase — RolesGuard now reads `@Roles()` via
 * `getAllAndOverride([handler, class])` (Phase 16 hardening), so a
 * class-level `@Roles()` would work too, but per-method keeps the required
 * role visible right next to each handler; matched here even though every
 * route happens to need the same role. `@Controller()` with full literal
 * per-method paths, matching PayoutsController's own admin/payouts* routes,
 * since these span several path families (admin/providers, admin/disputes,
 * admin/reservations, admin/payments, admin/metrics) rather than one shared
 * prefix. Zero business logic here: every handler validates via a DTO/param
 * and delegates to exactly one service method. ApiThrottlerGuard applies the
 * generous 'api' catch-all tier (Phase 16 — this controller had zero rate
 * limiting before, even though it's the admin panel); the other three named
 * tiers don't apply here, so the class skips them uniformly.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly metricsService: MetricsService,
    private readonly refundService: RefundService,
  ) {}

  @Get('admin/providers')
  @Roles('admin')
  @ApiOperation({
    summary:
      'Provider review queue (default: pending), full profiles incl. photos.',
  })
  @ApiPaginatedResponse(AdminProviderResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listProviders(
    @Query() query: ListAdminProvidersQueryDto,
  ): Promise<Paginated<AdminProviderResponse>> {
    return this.adminService.listProviders(query);
  }

  @Patch('admin/providers/:id/approve')
  @Roles('admin')
  @ApiOperation({
    summary: 'Approve a pending provider; SMS + public cache invalidation.',
  })
  @ApiErrorResponses(
    'PROVIDER_NOT_FOUND',
    'INVALID_STATE_TRANSITION',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  approveProvider(@Param('id') id: string): Promise<AdminProviderResponse> {
    return this.adminService.approveProvider(id);
  }

  @Patch('admin/providers/:id/suspend')
  @Roles('admin')
  @ApiOperation({
    summary: 'Suspend an approved provider; existing confirmed bookings stand.',
  })
  @ApiErrorResponses(
    'PROVIDER_NOT_FOUND',
    'INVALID_STATE_TRANSITION',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  suspendProvider(@Param('id') id: string): Promise<AdminProviderResponse> {
    return this.adminService.suspendProvider(id);
  }

  @Get('admin/disputes')
  @Roles('admin')
  @ApiOperation({
    summary: 'Open disputes queue with full reservation/party/payment context.',
  })
  @ApiPaginatedResponse(AdminDisputeResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listDisputes(
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<AdminDisputeResponse>> {
    return this.adminService.listDisputes(query);
  }

  @Patch('admin/disputes/:id/resolve')
  @Roles('admin')
  @ApiOperation({
    summary:
      'Resolve a dispute upheld/overturned; changes payout eligibility, not attendance.',
  })
  @ApiErrorResponses(
    'NOT_FOUND',
    'DISPUTE_ALREADY_RESOLVED',
    'VALIDATION_ERROR',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  resolveDispute(
    @Param('id') id: string,
    @Body() dto: ResolveDisputeDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<AdminDisputeResponse> {
    return this.adminService.resolveDispute(id, dto, user.sub);
  }

  @Get('admin/reservations')
  @Roles('admin')
  @ApiOperation({ summary: 'Read-only reservation oversight list.' })
  @ApiPaginatedResponse(AdminReservationResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listReservations(
    @Query() query: ListAdminReservationsQueryDto,
  ): Promise<Paginated<AdminReservationResponse>> {
    return this.adminService.listReservations(query);
  }

  @Get('admin/payments')
  @Roles('admin')
  @ApiOperation({ summary: 'Read-only payment oversight list.' })
  @ApiPaginatedResponse(PaymentResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listPayments(
    @Query() query: ListAdminPaymentsQueryDto,
  ): Promise<Paginated<PaymentResponse>> {
    return this.adminService.listPayments(query);
  }

  @Get('admin/metrics')
  @Roles('admin')
  @ApiOperation({
    summary: 'Day-one KPI dashboard for an explicit date range.',
  })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  getMetrics(
    @Query() query: AdminMetricsQueryDto,
  ): Promise<AdminMetricsResponse> {
    return this.metricsService.getMetrics(query);
  }

  @Post('admin/payments/:id/refund')
  @Roles('admin')
  @ApiOperation({
    summary: 'Send a captured payment back to the card it came from.',
    description:
      'The escape hatch, not the normal path — an ordinary cancellation ' +
      'refunds to wallet credit. Funded from the client’s wallet balance, so ' +
      'refunding more than they are owed is structurally impossible.',
  })
  @ApiErrorResponses(
    'UNAUTHORIZED',
    'FORBIDDEN',
    'NOT_FOUND',
    'REFUND_WINDOW_CLOSED',
    'INSUFFICIENT_WALLET_BALANCE',
  )
  async refundPayment(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: RefundPaymentDto,
  ): Promise<{ id: string; status: string; amountRial: number }> {
    const refund = await this.refundService.refund({
      paymentId: id,
      adminId: user.sub,
      amountRial: dto.amountRial,
      reason: dto.reason,
    });
    return {
      id: refund.id,
      status: refund.status,
      amountRial: refund.amountRial,
    };
  }
}
