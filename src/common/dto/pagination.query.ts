import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Shared pagination query for every list endpoint (§C.8). Defined once so
 * page/limit semantics — 1-based page, a hard 1..100 limit ceiling to cap
 * result-set size — are identical everywhere and never re-invented per module.
 * Query params arrive as strings, so @Type coerces them to numbers before the
 * numeric validators run.
 */
export class PaginationQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    default: 1,
    description: '1-based page number.',
  })
  @Type(() => Number)
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(1, { message: i18nValidationMessage('validation.min') })
  page: number = 1;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 20,
    description: 'Items per page (max 100).',
  })
  @Type(() => Number)
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(1, { message: i18nValidationMessage('validation.min') })
  @Max(100, { message: i18nValidationMessage('validation.max') })
  limit: number = 20;
}
