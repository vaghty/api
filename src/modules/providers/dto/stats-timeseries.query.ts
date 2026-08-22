import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { StatsRangeQueryDto } from './stats-range.query';

/** The two bucket widths a chart on a phone can render legibly. */
export const STATS_BUCKETS = ['day', 'week'] as const;
export type StatsBucket = (typeof STATS_BUCKETS)[number];

/**
 * B2's query. `bucket` is a closed set and validated as one, because the
 * value reaches `date_trunc` as a SQL literal — Postgres will not accept a
 * bound parameter in that position. The repository re-checks it rather than
 * trusting this DTO to be the only door, but this is where a bad value is
 * turned into a 400 instead of a 500.
 */
export class StatsTimeseriesQueryDto extends StatsRangeQueryDto {
  @ApiPropertyOptional({
    enum: STATS_BUCKETS,
    default: 'day',
    description: 'Bucket width. Tehran-local day or ISO week.',
  })
  @IsOptional()
  @IsIn(STATS_BUCKETS, { message: i18nValidationMessage('validation.enum') })
  bucket: StatsBucket = 'day';
}
