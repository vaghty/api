import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Query for GET /providers/me/username/available (B10).
 *
 * Deliberately NOT `@Matches(USERNAME_PATTERN)`. This endpoint's whole job is
 * to answer "is this name usable", and a badly-formed name is one of the
 * answers — rejecting it at the DTO would turn a legitimate question into a
 * 400 the onboarding field then has to special-case, which is exactly the
 * duplicated grammar B10 exists to remove.
 *
 * The one shape rule kept is a length ceiling, so the reserved-set lookup and
 * the uniqueness query are never handed an unbounded string.
 */
export class UsernameAvailabilityQueryDto {
  @ApiProperty({
    name: 'u',
    example: 'sara_barber',
    maxLength: 64,
    description: 'The candidate username. Malformed values are answered, not rejected.',
  })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(64, { message: i18nValidationMessage('validation.maxLength') })
  u: string;
}
