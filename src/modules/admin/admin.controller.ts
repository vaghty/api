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
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { AdminService } from './admin.service';
import { RefundService } from '../payments/refund.service';
import { RefundPaymentDto } from './dto/refund-payment.dto';
import { RefundResponse } from './dto/refund.response';
import { AdminPaymentResponse } from './dto/admin-payment.response';
import { MetricsService } from './metrics.service';
import { ListAdminProvidersQueryDto } from './dto/list-admin-providers.query';
import { ListAdminDisputesQueryDto } from './dto/list-admin-disputes.query';
import { ListAdminReservationsQueryDto } from './dto/list-admin-reservations.query';
import { ListAdminPaymentsQueryDto } from './dto/list-admin-payments.query';
import { ResolveDisputeDto } from './dto/resolve-dispute.dto';
import { AdminMetricsQueryDto } from './dto/admin-metrics.query';
import { AdminProviderResponse } from './dto/admin-provider.response';
import { AdminReservationResponse } from './dto/admin-reservation.response';
import { AdminDisputeResponse } from './dto/admin-dispute.response';
import { AdminMetricsResponse } from './dto/admin-metrics.response';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';
import { ApiPaginatedResponse } from '../../common/decorators/api-paginated-response.decorator';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { ListAdminClientsQueryDto } from './dto/list-admin-clients.query';
import { ListAdminSettlementRequestsQueryDto } from './dto/list-admin-settlement-requests.query';
import {
  ListLedgerAccountsQueryDto,
  ListLedgerTransactionsQueryDto,
} from './dto/list-admin-ledger.query';
import { OverrideCredibilityDto } from './dto/override-credibility.dto';
import {
  AdminClientResponse,
  AdminCredibilityResponse,
} from './dto/admin-client.response';
import {
  LedgerAccountResponse,
  LedgerTransactionResponse,
} from './dto/ledger.response';
import { SettlementRequestResponse } from '../reservations/dto/settlement-request.response';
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

  // ── D4-T11: the operator fills ───────────────────────────────────────
  //
  // Five surfaces that had a working backend and no way to look at it. All
  // read-only except the credibility override — the one place an operator
  // overrules a number the system computed for itself.

  @Get('admin/providers/:id')
  @Roles('admin')
  @ApiOperation({
    summary: 'One provider in full, with their portfolio.',
    description:
      'What the approve/suspend decision is actually made on. The list ' +
      'endpoint answers who needs a decision; this answers what you are ' +
      'deciding about.',
  })
  @ApiOkResponse({ type: AdminProviderResponse })
  @ApiErrorResponses('PROVIDER_NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN')
  getProvider(@Param('id') id: string): Promise<AdminProviderResponse> {
    return this.adminService.getProvider(id);
  }

  @Get('admin/clients')
  @Roles('admin')
  @ApiOperation({ summary: 'The client directory. Search by name or phone.' })
  @ApiPaginatedResponse(AdminClientResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listClients(
    @Query() query: ListAdminClientsQueryDto,
  ): Promise<Paginated<AdminClientResponse>> {
    return this.adminService.listClients(query);
  }

  @Get('admin/clients/:id/credibility')
  @Roles('admin')
  @ApiOperation({
    summary: 'A client’s credibility record, with the counts behind it.',
    description:
      'A client with no record is a client with no history — returned as a ' +
      'clean NEW tier, not a 404. Only an id that belongs to nobody 404s.',
  })
  @ApiOkResponse({ type: AdminCredibilityResponse })
  @ApiErrorResponses('NOT_FOUND', 'UNAUTHORIZED', 'FORBIDDEN')
  getCredibility(@Param('id') id: string): Promise<AdminCredibilityResponse> {
    return this.adminService.getCredibility(id);
  }

  @Patch('admin/clients/:id/credibility')
  @Roles('admin')
  @ApiOperation({
    summary: 'Override a client’s credibility tier and deposit floor.',
    description:
      'For the cases the history got wrong — a no-show recorded for a ' +
      'booking cancelled by phone, an outcome defaulted for a visit that ' +
      'never happened. NOT PERMANENT: credibility is recomputed after every ' +
      'terminal outcome and by the nightly sweep, and the next recomputation ' +
      'for this client will overwrite what you set here. The underlying ' +
      'counts are deliberately left untouched — they are the evidence. Your ' +
      'admin id and your stated reason are written to the application log.',
  })
  @ApiOkResponse({ type: AdminCredibilityResponse })
  @ApiErrorResponses(
    'VALIDATION_ERROR',
    'NOT_FOUND',
    'UNAUTHORIZED',
    'FORBIDDEN',
  )
  overrideCredibility(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: OverrideCredibilityDto,
  ): Promise<AdminCredibilityResponse> {
    return this.adminService.overrideCredibility(id, user.sub, dto);
  }

  @Get('admin/settlement-requests')
  @Roles('admin')
  @ApiOperation({
    summary: 'Provider-raised pay links, newest first.',
    description:
      'The one money object that had no operator view at all — which is ' +
      'where "I sent the link" versus "I never got it" lands.',
  })
  @ApiPaginatedResponse(SettlementRequestResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listSettlementRequests(
    @Query() query: ListAdminSettlementRequestsQueryDto,
  ): Promise<Paginated<SettlementRequestResponse>> {
    return this.adminService.listSettlementRequests(query);
  }

  @Get('admin/ledger/accounts')
  @Roles('admin')
  @ApiOperation({
    summary: 'Ledger accounts and their balances.',
    description:
      'Read-only, structurally: there is no admin route that posts or ' +
      'adjusts an entry. LedgerService is the only writer of these tables, ' +
      'and it is reached through operations that carry a reason.',
  })
  @ApiPaginatedResponse(LedgerAccountResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listLedgerAccounts(
    @Query() query: ListLedgerAccountsQueryDto,
  ): Promise<Paginated<LedgerAccountResponse>> {
    return this.adminService.listLedgerAccounts(query);
  }

  @Get('admin/ledger/transactions')
  @Roles('admin')
  @ApiOperation({
    summary: 'Journal entries with both legs, newest first.',
    description:
      'Filter by `reservationId` for every movement of money one booking ' +
      'caused — the drill-down for a provider disputing what they were paid.',
  })
  @ApiPaginatedResponse(LedgerTransactionResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listLedgerTransactions(
    @Query() query: ListLedgerTransactionsQueryDto,
  ): Promise<Paginated<LedgerTransactionResponse>> {
    return this.adminService.listLedgerTransactions(query);
  }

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
    summary: 'Disputes queue with full reservation/party/payment context.',
    description:
      'Defaults to the OPEN queue — the decisions still waiting on a human, ' +
      'oldest first. Pass `status=resolved` for the record of what was ' +
      'already decided, newest first: a resolution nobody can read back is a ' +
      'money decision with no audit trail.',
  })
  @ApiPaginatedResponse(AdminDisputeResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listDisputes(
    @Query() query: ListAdminDisputesQueryDto,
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
  @ApiPaginatedResponse(AdminPaymentResponse)
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  listPayments(
    @Query() query: ListAdminPaymentsQueryDto,
  ): Promise<Paginated<AdminPaymentResponse>> {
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
  @ApiCreatedResponse({ type: RefundResponse })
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
  ): Promise<RefundResponse> {
    const refund = await this.refundService.refund({
      paymentId: id,
      adminId: user.sub,
      amountRial: dto.amountRial,
      reason: dto.reason,
    });
    return RefundResponse.fromEntity(refund);
  }
}
