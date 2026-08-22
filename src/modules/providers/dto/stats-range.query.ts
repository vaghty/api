import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * The shared window for B1/B2/B3.
 *
 * Both bounds are OPTIONAL here, unlike AgendaQueryDto where both are
 * required. The difference is not an inconsistency: the agenda is
 * unpaginated and unbounded, so an absent bound there is a table scan, while
 * every stats query is an aggregate that returns a fixed handful of rows no
 * matter how wide the window. The cost of a missing bound is bounded, so a
 * default is safe — and "open the stats tab and see something" is the
 * overwhelmingly common request, which a required-parameter contract turns
 * into a decision every caller has to make identically.
 *
 * The default (`STATS_DEFAULT_RANGE_DAYS`, applied in StatsService, not here)
 * is the last 30 Tehran days ending today. The ceiling is a year, enforced in
 * the service beside it — both are business rules, and putting the ceiling in
 * a decorator would leave it unenforced for any future caller that builds the
 * range itself.
 *
 * Tehran CALENDAR DATES, not instants — a provider's month is a month on
 * their own wall clock.
 */
export class StatsRangeQueryDto {
  @ApiPropertyOptional({
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
    example: '2026-08-01',
    description:
      'Inclusive lower bound, Tehran calendar date. Defaults to 29 days before `to`.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nValidationMessage('validation.isoDate'),
  })
  from?: string;

  @ApiPropertyOptional({
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
    example: '2026-08-30',
    description:
      'Inclusive upper bound, Tehran calendar date. Defaults to today in Tehran.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: i18nValidationMessage('validation.isoDate'),
  })
  to?: string;
}
