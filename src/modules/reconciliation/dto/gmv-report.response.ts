import { ApiProperty } from '@nestjs/swagger';
import { GmvRow } from '../repositories/finance-report.repository';

/** One month of transacted service value, with the platform's take beside it. */
export class GmvRowResponse {
  @ApiProperty({ example: '2026-08', description: 'Tehran month, YYYY-MM.' })
  period: string;

  @ApiProperty() bookings: number;

  @ApiProperty({
    description:
      'Service value transacted, including remainders settled in cash — ' +
      'larger than what moved through the platform.',
  })
  gmvRial: number;

  @ApiProperty({ description: 'What actually moved through the gateway.' })
  capturedRial: number;

  @ApiProperty() commissionRial: number;

  @ApiProperty() guaranteeFeeRial: number;

  @ApiProperty({
    description:
      '(commission + guarantee fee) ÷ GMV, in basis points. Computed here ' +
      'rather than in the client so every consumer reports the same take rate.',
  })
  takeRateBp: number;
}

/** GET /admin/finance/gmv — GMV by month. */
export class GmvReportResponse {
  @ApiProperty({ format: 'date-time' }) from: string;

  @ApiProperty({ format: 'date-time' }) to: string;

  @ApiProperty({ type: [GmvRowResponse] }) rows: GmvRowResponse[];

  static of(from: Date, to: Date, rows: GmvRow[]): GmvReportResponse {
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      rows: rows.map((row) => ({ ...row, takeRateBp: takeRateBp(row) })),
    };
  }
}

/** Exported so the CSV export renders the same column the JSON does. */
export function takeRateBp(row: GmvRow): number {
  if (row.gmvRial === 0) return 0;
  return Math.round(
    ((row.commissionRial + row.guaranteeFeeRial) * 10_000) / row.gmvRial,
  );
}
