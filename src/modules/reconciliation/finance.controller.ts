import { Controller, Get, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import { DateTime } from 'luxon';
import { ReconciliationService } from './reconciliation.service';
import { FinanceReportRepository } from './repositories/finance-report.repository';
import { FinanceQueryDto } from './dto/finance-query.dto';
import { toCsv } from './csv.util';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApiThrottlerGuard } from '../../common/guards/api-throttler.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { ApiErrorResponses } from '../../common/decorators/api-error-responses.decorator';

/**
 * The finance surface: what the platform is holding, what it earned, and
 * whether the books agree with the bank.
 *
 * Everything here is read-only and derived from the ledger, with one
 * exception — POST /admin/finance/reconcile, which re-runs today's check on
 * demand. That still writes nothing but a verdict row.
 *
 * CSV export is a first-class output rather than an afterthought. The
 * revenue document is explicit that Vaghty should export to the accountant's
 * tools rather than grow an accounting product of its own, so every report
 * answers `?format=csv`.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/finance')
@UseGuards(JwtAuthGuard, RolesGuard, ApiThrottlerGuard)
@SkipThrottle({ default: true, public: true, paymentCallback: true })
export class FinanceController {
  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly reports: FinanceReportRepository,
  ) {}

  @Get('position')
  @Roles('admin')
  @ApiOperation({
    summary: 'What the platform is holding right now, and on whose behalf.',
    description:
      'Escrow, client credit, and provider earnings are liabilities — money ' +
      'in our custody that belongs to someone else. Only the difference ' +
      'between cash and those liabilities is actually the platform’s.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async position(): Promise<{
    cashVandarRial: number;
    escrowOutstandingRial: number;
    clientLiabilityRial: number;
    providerLiabilityRial: number;
    providerDebitRial: number;
    totalLiabilityRial: number;
    platformSurplusRial: number;
  }> {
    const snapshot = await this.reconciliation.liabilities();
    const totalLiabilityRial =
      snapshot.escrowOutstandingRial +
      snapshot.clientLiabilityRial +
      snapshot.providerLiabilityRial;
    return {
      ...snapshot,
      totalLiabilityRial,
      // Should be >= 0 at all times. Negative means the platform has spent
      // custodial money, which is the single worst state this system can be
      // in, and is why this number is surfaced rather than derived ad hoc.
      platformSurplusRial: snapshot.cashVandarRial - totalLiabilityRial,
    };
  }

  @Get('revenue')
  @Roles('admin')
  @ApiOperation({ summary: 'Revenue and expense by line, for a period.' })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  async revenue(
    @Query() query: FinanceQueryDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<unknown> {
    const { from, to } = resolvePeriod(query);
    const lines = await this.reports.revenueByLine(from, to);
    if (query.format === 'csv') {
      return sendCsv(
        reply,
        'revenue',
        ['kind', 'amountRial'],
        lines.map((line) => ({ ...line })),
      );
    }
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      lines,
      totalRial: lines.reduce((sum, line) => sum + line.amountRial, 0),
    };
  }

  @Get('gmv')
  @Roles('admin')
  @ApiOperation({
    summary: 'GMV by month, with the platform’s take alongside it.',
    description:
      'GMV is the service value transacted, which is larger than what moved ' +
      'through the platform whenever a client pays a deposit online and the ' +
      'remainder in cash. Both figures are reported.',
  })
  @ApiErrorResponses('VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN')
  async gmv(
    @Query() query: FinanceQueryDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<unknown> {
    const { from, to } = resolvePeriod(query);
    const rows = await this.reports.gmvByMonth(from, to);
    const withTakeRate = rows.map((row) => ({
      ...row,
      takeRateBp:
        row.gmvRial === 0
          ? 0
          : Math.round(
              ((row.commissionRial + row.guaranteeFeeRial) * 10_000) /
                row.gmvRial,
            ),
    }));
    if (query.format === 'csv') {
      return sendCsv(
        reply,
        'gmv',
        [
          'period',
          'bookings',
          'gmvRial',
          'capturedRial',
          'commissionRial',
          'guaranteeFeeRial',
          'takeRateBp',
        ],
        withTakeRate,
      );
    }
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      rows: withTakeRate,
    };
  }

  @Get('reconciliations')
  @Roles('admin')
  @ApiOperation({ summary: 'The last 30 nightly reconciliation verdicts.' })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async reconciliations(): Promise<unknown> {
    const runs = await this.reconciliation.listRecent(30);
    return {
      runs: runs.map((run) => ({
        runDate: run.runDate,
        status: run.status,
        ledgerCashRial: run.ledgerCashRial,
        gatewayBalanceRial: run.gatewayBalanceRial,
        differenceRial: run.differenceRial,
        invariantsHealthy: run.invariantsHealthy,
        completedAt: run.completedAt?.toISOString() ?? null,
      })),
    };
  }

  @Post('reconcile')
  @Roles('admin')
  @ApiOperation({
    summary: 'Re-run today’s reconciliation now.',
    description:
      'Writes only a verdict. Nothing is ever auto-corrected — which side ' +
      'of a mismatch is wrong decides the fix.',
  })
  @ApiErrorResponses('UNAUTHORIZED', 'FORBIDDEN')
  async reconcile(): Promise<{
    runDate: string;
    status: string;
    differenceRial: number | null;
    matched: boolean;
  }> {
    const outcome = await this.reconciliation.reconcile();
    return {
      runDate: outcome.run.runDate,
      status: outcome.run.status,
      differenceRial: outcome.run.differenceRial,
      matched: outcome.matched,
    };
  }
}

/** Defaults to the trailing twelve months, which is what an accountant asks for. */
function resolvePeriod(query: FinanceQueryDto): { from: Date; to: Date } {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from
    ? new Date(query.from)
    : DateTime.fromJSDate(to).minus({ months: 12 }).toJSDate();
  return { from, to };
}

function sendCsv(
  reply: FastifyReply,
  name: string,
  columns: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
): string {
  const stamp = DateTime.now().setZone('Asia/Tehran').toISODate();
  void reply.header('content-type', 'text/csv; charset=utf-8');
  void reply.header(
    'content-disposition',
    `attachment; filename="vaghty-${name}-${stamp}.csv"`,
  );
  return toCsv(columns, rows);
}
