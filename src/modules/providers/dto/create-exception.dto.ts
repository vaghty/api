import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { ExceptionType } from '../../../common/enums';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Body for POST /providers/me/exceptions. Shape-only validation here;
 * business rules that depend on `type` (day_off requires no times,
 * custom_block requires both) live in ExceptionsService because they're
 * cross-field and carry their own catalog error (VALIDATION_ERROR /
 * EXCEPTION_IN_PAST), not a shape a single decorator can express cleanly.
 */
export class CreateExceptionDto {
  @ApiProperty({ pattern: DATE_PATTERN.source, example: '2026-08-20' })
  @Matches(DATE_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  date: string;

  @ApiProperty({ enum: ExceptionType })
  @IsEnum(ExceptionType, { message: i18nValidationMessage('validation.enum') })
  type: ExceptionType;

  @ApiPropertyOptional({ pattern: HHMM_PATTERN.source, example: '13:00' })
  @IsOptional()
  @Matches(HHMM_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  startTime?: string;

  @ApiPropertyOptional({ pattern: HHMM_PATTERN.source, example: '15:00' })
  @IsOptional()
  @Matches(HHMM_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  endTime?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  note?: string;
}
