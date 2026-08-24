import { ApiProperty } from '@nestjs/swagger';
import { ReconciliationStatus } from '../../../common/enums';
import { ReconciliationRun } from '../entities/reconciliation-run.entity';

/** One night's verdict on whether the books agree with the bank. */
export class ReconciliationRunResponse {
  @ApiProperty({ format: 'date', example: '2026-08-23' }) runDate: string;

  @ApiProperty({
    enum: ReconciliationStatus,
    description:
      '`unavailable` means Vandar could not be reached — an operational ' +
      'problem. `mismatch` means the two sides disagree — a money incident. ' +
      'They are deliberately different statuses.',
  })
  status: ReconciliationStatus;

  @ApiProperty({ type: Number, nullable: true }) ledgerCashRial: number | null;

  @ApiProperty({ type: Number, nullable: true })
  gatewayBalanceRial: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'gateway − ledger. Negative means the pool is short.',
  })
  differenceRial: number | null;

  @ApiProperty({
    description: 'Ledger self-consistency, independent of anything Vandar says.',
  })
  invariantsHealthy: boolean;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  completedAt: string | null;

  static fromEntity(run: ReconciliationRun): ReconciliationRunResponse {
    return {
      runDate: run.runDate,
      status: run.status,
      ledgerCashRial: run.ledgerCashRial,
      gatewayBalanceRial: run.gatewayBalanceRial,
      differenceRial: run.differenceRial,
      invariantsHealthy: run.invariantsHealthy,
      completedAt: run.completedAt?.toISOString() ?? null,
    };
  }
}

/** GET /admin/finance/reconciliations — the last 30 verdicts. */
export class ReconciliationRunsResponse {
  @ApiProperty({ type: [ReconciliationRunResponse] })
  runs: ReconciliationRunResponse[];
}
