import { ApiProperty } from '@nestjs/swagger';
import { ReconciliationStatus } from '../../../common/enums';

/**
 * POST /admin/finance/reconcile — the verdict from an on-demand re-run.
 *
 * Writes nothing but this verdict. Nothing is ever auto-corrected: which side
 * of a mismatch is wrong decides the fix, and a plug entry would destroy the
 * evidence of what happened.
 */
export class ReconcileResultResponse {
  @ApiProperty({ format: 'date', example: '2026-08-23' }) runDate: string;

  @ApiProperty({ enum: ReconciliationStatus }) status: ReconciliationStatus;

  @ApiProperty({ type: Number, nullable: true }) differenceRial: number | null;

  @ApiProperty({
    description:
      'True only when the two sides agree. False covers both a real ' +
      'mismatch and an unreachable gateway — read `status` to tell them apart.',
  })
  matched: boolean;
}
