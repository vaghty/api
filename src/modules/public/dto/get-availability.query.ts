import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Query for GET /public/providers/:username/availability. Shape-only check
 * here (same pattern as providers/dto/create-exception.dto.ts); whether the
 * string is an actual calendar date and inside the booking window is a
 * semantic check AvailabilityService.assertDateInRange already owns
 * (VALIDATION_ERROR for an unparseable date, DATE_OUT_OF_RANGE for a valid
 * one outside the window) — duplicating that logic in a DTO would just create
 * a second place for the two checks to drift apart.
 */
export class GetAvailabilityQueryDto {
  @ApiProperty({ pattern: DATE_PATTERN.source, example: '2026-08-20' })
  @Matches(DATE_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  date: string;
}
