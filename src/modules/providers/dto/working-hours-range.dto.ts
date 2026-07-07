import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Matches, Max, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/** HH:mm, 24-hour, zero-padded — chosen so plain string comparison ("09:00" < "13:00") is a valid ordering check. */
const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * One open range within a single day of the weekly template. A day may
 * appear zero times (closed) or more than once (e.g. a lunch-break split
 * day: 09:00-13:00 and 15:00-20:00) — see WorkingHours entity's own header.
 */
export class WorkingHoursRangeDto {
  @ApiProperty({
    minimum: 0,
    maximum: 6,
    description: '0 = Sunday .. 6 = Saturday.',
  })
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  @Max(6, { message: i18nValidationMessage('validation.max') })
  dayOfWeek: number;

  @ApiProperty({ pattern: HHMM_PATTERN.source, example: '09:00' })
  @Matches(HHMM_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  startTime: string;

  @ApiProperty({ pattern: HHMM_PATTERN.source, example: '18:00' })
  @Matches(HHMM_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  endTime: string;
}
