import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { Language } from '../../../common/enums';

/**
 * Body for PATCH /clients/me. Both fields are optional — a client may update
 * just their name, just their preferred language, or both in one call.
 * Changing preferredLang only affects future SMS; it has no bearing on the
 * per-request HTTP response language (resolved separately via ?lang/x-lang).
 */
export class UpdateClientDto {
  @ApiPropertyOptional({
    maxLength: 120,
    example: 'Sara Ahmadi',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(120, { message: i18nValidationMessage('validation.maxLength') })
  name?: string;

  @ApiPropertyOptional({ enum: Language })
  @IsOptional()
  @IsEnum(Language, { message: i18nValidationMessage('validation.enum') })
  preferredLang?: Language;
}
