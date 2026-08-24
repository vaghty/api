import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { Language, ProviderCategory } from '../../../common/enums';

/**
 * Body for PATCH /providers/me. `username` is deliberately NOT a field here —
 * it has its own set-once endpoint (POST /providers/me/username) because
 * silently allowing it through a general profile PATCH would make it too easy
 * to break a link a provider has already printed on a business card or an
 * Instagram bio (see docs/roadmap.md Phase 7.1).
 */
export class UpdateProviderDto {
  @ApiPropertyOptional({ maxLength: 120, example: 'Sara the Barber' })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(120, { message: i18nValidationMessage('validation.maxLength') })
  displayName?: string;

  @ApiPropertyOptional({ enum: ProviderCategory })
  @IsOptional()
  @IsEnum(ProviderCategory, {
    message: i18nValidationMessage('validation.enum'),
  })
  category?: ProviderCategory;

  /**
   * Explicitly nullable, unlike `displayName`.
   *
   * A bio and an address are optional facts about a business, and «I deleted
   * my address» has to be expressible. Omitting the key means «leave it
   * alone», which is the right default for a PATCH — but it left the provider
   * app with no way to clear a field at all: an emptied box would either send
   * nothing and silently keep the old text, or send `''` and store an empty
   * string in a column whose null already means «not provided».
   *
   * `@ValidateIf` is what makes the pair work: `@IsOptional()` alone skips
   * validation for null, but `@IsString()` would still reject it if the key
   * were required, and typing it `string` would make the null a lie in the
   * generated client.
   */
  @ApiPropertyOptional({ maxLength: 2000, nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(2000, { message: i18nValidationMessage('validation.maxLength') })
  bio?: string | null;

  @ApiPropertyOptional({ maxLength: 255, nullable: true, type: String })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  address?: string | null;

  @ApiPropertyOptional({ enum: Language })
  @IsOptional()
  @IsEnum(Language, { message: i18nValidationMessage('validation.enum') })
  preferredLang?: Language;
}
