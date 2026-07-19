import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

// 10 billion Rial (1 billion Toman) — far above any realistic v1 service
// price. Sized only to catch fat-finger extra-zero typos (docs/vaghty.md
// §12: "no negative or absurd values"), not to model a real business
// ceiling, so it's defined once here rather than re-derived per DTO.
export const MAX_PRICE_RIAL = 10_000_000_000;

/**
 * Body for POST /providers/me/services. Bounds (5-480 min, 0 <= price <=
 * MAX_PRICE_RIAL) are the product spec's "no negative or absurd values" rule
 * (docs/vaghty.md §12) made concrete — enforced here via class-validator,
 * which runs inside the global, backend-only I18nValidationPipe. That IS the
 * server-side check the roadmap calls for: nothing about it trusts the client.
 */
export class CreateServiceDto {
  @ApiProperty({ maxLength: 120, example: "Men's Haircut" })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  @MaxLength(120, { message: i18nValidationMessage('validation.maxLength') })
  name: string;

  @ApiProperty({ minimum: 5, maximum: 480, example: 30 })
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(5, { message: i18nValidationMessage('validation.min') })
  @Max(480, { message: i18nValidationMessage('validation.max') })
  durationMin: number;

  @ApiProperty({
    minimum: 0,
    maximum: MAX_PRICE_RIAL,
    example: 500000,
    description:
      'Always Rial, never Toman. 0 is valid and means a free service (a ' +
      'consultation, a touch-up included with another booking) — the ' +
      'no-show guarantee still applies via the platform fee.',
  })
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  @Max(MAX_PRICE_RIAL, { message: i18nValidationMessage('validation.max') })
  priceRial: number;

  /**
   * Omitted means true, matching the column default — the overwhelmingly
   * common case is full prepayment, and that is what makes the no-show
   * guarantee work. The entity has carried this column since the schema was
   * written; it was simply never surfaced on the DTO, so every request that
   * sent it was rejected by `forbidNonWhitelisted`.
   */
  @ApiPropertyOptional({
    default: true,
    description:
      'true: client prepays the full price. false: deposit only, remainder ' +
      'settled at the visit.',
  })
  @IsOptional()
  @IsBoolean({ message: i18nValidationMessage('validation.boolean') })
  isFullPrice?: boolean;
}
