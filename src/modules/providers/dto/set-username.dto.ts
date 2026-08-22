import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { USERNAME_PATTERN } from '../providers.constants';

/**
 * Body for POST /providers/me/username — the set-once public URL slug
 * (vaghty.com/:username). Lowercase-only, no leading/trailing punctuation
 * ambiguity: exactly `[a-z0-9_]`, 3-30 chars. The reserved-word blocklist and
 * the set-once/uniqueness rules are business logic (ProvidersService), not
 * shape validation, so they live outside this DTO.
 */
export class SetUsernameDto {
  @ApiProperty({
    pattern: '^[a-z0-9_]{3,30}$',
    example: 'sara_barber',
  })
  @Matches(USERNAME_PATTERN, {
    message: i18nValidationMessage('validation.pattern'),
  })
  username: string;
}
