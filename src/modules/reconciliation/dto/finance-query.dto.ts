import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/** Period selector for the admin finance reports. */
export class FinanceQueryDto {
  @ApiPropertyOptional({
    description: 'Inclusive start, ISO-8601. Defaults to 12 months ago.',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  from?: string;

  @ApiPropertyOptional({
    description: 'Exclusive end, ISO-8601. Defaults to now.',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  to?: string;

  @ApiPropertyOptional({
    description: 'json (default) or csv, for spreadsheet export.',
    enum: ['json', 'csv'],
  })
  @IsOptional()
  @IsIn(['json', 'csv'], { message: i18nValidationMessage('validation.enum') })
  format?: 'json' | 'csv';
}
