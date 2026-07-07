import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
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

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(2000, { message: i18nValidationMessage('validation.maxLength') })
  bio?: string;

  @ApiPropertyOptional({ maxLength: 255 })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  address?: string;

  @ApiPropertyOptional({ enum: Language })
  @IsOptional()
  @IsEnum(Language, { message: i18nValidationMessage('validation.enum') })
  preferredLang?: Language;
}
