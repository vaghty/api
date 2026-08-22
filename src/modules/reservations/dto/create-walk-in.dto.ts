import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Body for POST /providers/me/reservations — the walk-in (B9).
 *
 * Notably ABSENT, and absent on purpose: `depositRial`, `useWalletCredit`,
 * and `deeplinkToken`. A walk-in takes no deposit, moves no money and has no
 * attribution to resolve, so offering those fields would be offering settings
 * that cannot do anything. See ReservationsService.createWalkIn for why.
 *
 * `providerUsername` is absent too — the provider is the authenticated
 * caller. Accepting one would create a route where a provider names a
 * different provider, which is either redundant or a bug.
 *
 * `phone` is checked only for presence/type here; canonicalization to E.164
 * happens in the service through normalizeIranPhone, exactly as the OTP path
 * does — one phone grammar in the codebase, not two.
 */
export class CreateWalkInDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 10,
    description: 'Services performed; durations and prices are summed.',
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

  @ApiProperty({
    example: '2026-08-22T09:30:00.000Z',
    description:
      'When the appointment starts, UTC. May be in the past — a provider ' +
      'recording this morning’s walk-in at lunchtime is the normal case.',
  })
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  startTime: string;

  @ApiProperty({
    example: '09123456789',
    description:
      'The client’s mobile. Required, because it is the only identity a ' +
      'client has on Vaghty — it is what links this visit to their history, ' +
      'their credibility, and any future booking they make themselves.',
  })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  phone: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description:
      'Only used when this phone is new to Vaghty. An existing client’s own ' +
      'name is never overwritten by a provider typing it differently.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(120, { message: i18nValidationMessage('validation.maxLength') })
  clientName?: string;
}
