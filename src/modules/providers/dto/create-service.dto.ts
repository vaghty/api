import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Body for POST /providers/me/services. Bounds (5-480 min, price >= 0) are
 * the product spec's "no negative or absurd values" rule (docs/uranium.md
 * §12) made concrete — enforced here via class-validator, which runs inside
 * the global, backend-only I18nValidationPipe. That IS the server-side check
 * the roadmap calls for: nothing about it trusts the client.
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
    example: 500000,
    description: 'Always Rial, never Toman.',
  })
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  priceRial: number;
}
