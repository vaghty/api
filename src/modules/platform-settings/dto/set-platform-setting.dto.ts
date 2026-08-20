import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PlatformSettingKey } from '../../../common/enums';

/**
 * Body for POST /admin/settings. Only shape and non-negativity are checked
 * here; the per-key range and the cross-key window ordering live in
 * PlatformSettingsService, because they are business invariants rather than
 * request-shape rules and must hold for every writer, not just this route.
 */
export class SetPlatformSettingDto {
  @ApiProperty({ enum: PlatformSettingKey })
  @IsEnum(PlatformSettingKey, {
    message: i18nValidationMessage('validation.enum'),
  })
  key: PlatformSettingKey;

  @ApiProperty({
    description:
      'Interpreted per the key’s unit — basis points, Rial, hours, days, or a count.',
  })
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  value: number;

  @ApiPropertyOptional({ description: 'Why the change was made.' })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(255, { message: i18nValidationMessage('validation.maxLength') })
  note?: string;
}
