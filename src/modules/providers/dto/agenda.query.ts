import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Query for GET /providers/me/agenda (B6).
 *
 * Both bounds are REQUIRED, unlike ListProviderReservationsQueryDto where
 * they are independently optional. That endpoint is paginated, so an
 * unbounded query is merely a large result set walked page by page; this one
 * is deliberately unpaginated, and an unbounded unpaginated query over a
 * provider's whole history is a table scan the client did not mean to ask
 * for. Requiring both bounds makes the expensive case unrepresentable rather
 * than merely discouraged.
 *
 * Tehran CALENDAR DATES, not instants: a provider's month view is a month in
 * their own wall clock, and passing ISO instants here would push the
 * zone maths onto every caller (see tehranDateRangeToUtcInterval). The
 * range-length bound is business logic and lives in ProvidersService.
 */
export class AgendaQueryDto {
  @ApiProperty({
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
    example: '2026-08-01',
    description: 'Inclusive lower bound, Tehran calendar date.',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nValidationMessage('validation.isoDate'),
  })
  from: string;

  @ApiProperty({
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
    example: '2026-08-31',
    description: 'Inclusive upper bound, Tehran calendar date.',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nValidationMessage('validation.isoDate'),
  })
  to: string;
}
