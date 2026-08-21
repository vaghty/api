import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Query for GET /public/providers/:username/quote.
 *
 * Bounds mirror CreateReservationDto exactly (1–10 services, unique, UUID v4)
 * so a quote can never succeed for a basket the hold would reject — the whole
 * point of the endpoint is that the client is shown the number they will
 * actually be charged.
 */
export class QuoteQueryDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 10,
    description:
      'Service ids to price together. Repeat the parameter ' +
      '(?serviceIds=a&serviceIds=b) or pass a comma-separated list.',
  })
  // A single ?serviceIds=x arrives as a string, not an array; a comma-separated
  // list is the form a URLSearchParams-built query naturally produces. Both are
  // normalised here so the validators below always see an array.
  @Transform(({ value }: { value: unknown }) => {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return value;
  })
  @IsArray({ message: i18nValidationMessage('validation.pattern') })
  @ArrayMinSize(1, { message: i18nValidationMessage('validation.min') })
  @ArrayMaxSize(10, { message: i18nValidationMessage('validation.max') })
  @ArrayUnique({ message: i18nValidationMessage('validation.arrayUnique') })
  @IsUUID('4', {
    each: true,
    message: i18nValidationMessage('validation.pattern'),
  })
  serviceIds: string[];

  @ApiPropertyOptional({
    example: 2_500_000,
    description:
      'A proposed deposit in Rial. Omit to be quoted the floor — the minimum ' +
      'the provider will accept. A value outside [minDepositRial, ' +
      'maxDepositRial] is clamped in the response rather than rejected, so a ' +
      'slider can be dragged freely without the request failing.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? Number(value) : value,
  )
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  depositRial?: number;
}
