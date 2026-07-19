import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { MAX_PRICE_RIAL } from './create-service.dto';

/**
 * Body for PATCH /providers/me/services/:id. Same bounds as creation, all
 * optional (a caller may update just the name, just the price, or any
 * combination). Editing never touches historical reservations — line-item
 * snapshots at booking time make that structurally true regardless of what
 * changes here (see ReservationLineItem).
 */
export class UpdateServiceDto {
  @ApiPropertyOptional({ maxLength: 120, example: "Men's Haircut" })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(120, { message: i18nValidationMessage('validation.maxLength') })
  name?: string;

  @ApiPropertyOptional({ minimum: 5, maximum: 480, example: 30 })
  @IsOptional()
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(5, { message: i18nValidationMessage('validation.min') })
  @Max(480, { message: i18nValidationMessage('validation.max') })
  durationMin?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: MAX_PRICE_RIAL,
    example: 500000,
  })
  @IsOptional()
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  @Max(MAX_PRICE_RIAL, { message: i18nValidationMessage('validation.max') })
  priceRial?: number;

  @ApiPropertyOptional({
    description:
      'true: client prepays the full price. false: deposit only, remainder ' +
      'settled at the visit.',
  })
  @IsOptional()
  @IsBoolean({ message: i18nValidationMessage('validation.boolean') })
  isFullPrice?: boolean;
}
