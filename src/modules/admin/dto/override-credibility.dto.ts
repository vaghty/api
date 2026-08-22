import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { CredibilityTier } from '../../../common/enums';

/**
 * The admin credibility override (D4-T11).
 *
 * ── WHY AN OVERRIDE EXISTS AT ALL ─────────────────────────────────────────
 *
 * Credibility is computed from reservation history and recomputed on a
 * rolling window, deliberately, so it cannot be argued with. But the history
 * is not always right: a provider marks a client no-show for an appointment
 * they cancelled by phone, the outcome-default job completes a booking that
 * never happened, a client is standing in a hospital. Without an override the
 * only remedy is editing reservations to change a derived number, which
 * corrupts the record the number is derived FROM.
 *
 * ── WHY IT IS FRAGILE ON PURPOSE ──────────────────────────────────────────
 *
 * `CredibilityService.recalculate` runs after every terminal outcome and in a
 * nightly sweep, and it will overwrite whatever is set here the next time
 * this client's history changes. That is stated in the endpoint description
 * rather than defended against with a sticky flag: a permanent manual
 * exemption to the anti-no-show system is a thing that gets granted once and
 * then forgotten, and the honest tool for "this person should never carry a
 * floor" is a policy change, not a row nobody can see.
 *
 * `reason` is required. An override with no recorded reason is indistinguishable
 * from an accident when someone reads the log six months later.
 */
export class OverrideCredibilityDto {
  @ApiProperty({ enum: CredibilityTier })
  @IsEnum(CredibilityTier, { message: i18nValidationMessage('validation.enum') })
  tier: CredibilityTier;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 10000,
    description:
      'Deposit floor in basis points. Omit to leave the current floor ' +
      'untouched and change only the tier.',
  })
  @IsOptional()
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  @Max(10_000, { message: i18nValidationMessage('validation.max') })
  effectiveMinDepositBp?: number;

  @ApiProperty({
    maxLength: 500,
    description: 'Why. Recorded in the application log with the operator’s id.',
  })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(500, { message: i18nValidationMessage('validation.maxLength') })
  reason: string;
}
