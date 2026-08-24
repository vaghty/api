import { ApiProperty } from '@nestjs/swagger';
import { LedgerAccountKind } from '../../../common/enums';
import { RevenueLine } from '../repositories/finance-report.repository';

/** One revenue or expense line for the period. */
export class RevenueLineResponse {
  @ApiProperty({
    enum: LedgerAccountKind,
    description:
      'The ledger account kind the line came from — a revenue kind is ' +
      'income, an expense kind is cost. Enumerated so the admin app can key ' +
      'an exhaustive Persian label map off it.',
  })
  kind: string;

  @ApiProperty() amountRial: number;
}

/** GET /admin/finance/revenue — revenue and expense by line, for a period. */
export class RevenueReportResponse {
  @ApiProperty({ format: 'date-time' }) from: string;

  @ApiProperty({ format: 'date-time' }) to: string;

  @ApiProperty({ type: [RevenueLineResponse] }) lines: RevenueLineResponse[];

  @ApiProperty({ description: 'Sum of every line — revenue net of expense.' })
  totalRial: number;

  static of(from: Date, to: Date, lines: RevenueLine[]): RevenueReportResponse {
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      lines: lines.map((line) => ({
        kind: line.kind,
        amountRial: line.amountRial,
      })),
      totalRial: lines.reduce((sum, line) => sum + line.amountRial, 0),
    };
  }
}
