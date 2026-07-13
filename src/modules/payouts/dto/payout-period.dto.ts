import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Shared periodStart/periodEnd shape for the two admin payout-aggregation
 * endpoints: GET /admin/payouts (query, via ListAdminPayoutsQueryDto) and
 * POST /admin/payouts/run (body). Both a Tehran-calendar date pair — the
 * same shape `Payout.periodStart`/`periodEnd` already store as `date`
 * columns — so one validated shape backs both call sites.
 */
export class PayoutPeriodDto {
  @ApiProperty({ pattern: DATE_PATTERN.source, example: '2026-07-01' })
  @Matches(DATE_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  periodStart: string;

  @ApiProperty({ pattern: DATE_PATTERN.source, example: '2026-07-15' })
  @Matches(DATE_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  periodEnd: string;
}
