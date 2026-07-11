import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Query for GET /public/providers/:username/next-available. Bounds (5–480
 * minutes) mirror providers/dto/create-service.dto.ts's durationMin — the two
 * must agree since a caller typically sums a real set of service durations
 * before asking for the next slot that fits them.
 */
export class NextAvailableQueryDto {
  @ApiProperty({ minimum: 5, maximum: 480, example: 30 })
  @Type(() => Number)
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(5, { message: i18nValidationMessage('validation.min') })
  @Max(480, { message: i18nValidationMessage('validation.max') })
  durationMin: number;
}
