import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { i18nValidationMessage } from 'nestjs-i18n';
import { ProviderKnownClient } from '../entities/provider-known-client.entity';

export class KnownClientEntryDto {
  @ApiProperty({ example: '09123456789' })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(20, { message: i18nValidationMessage('validation.maxLength') })
  phone: string;

  @ApiPropertyOptional({ example: 'Maryam — Tuesdays' })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(120, { message: i18nValidationMessage('validation.maxLength') })
  label?: string;
}

/**
 * Bulk registration. Capped at 500 per request so a provider importing a
 * whole contact list does it in visible batches rather than one enormous
 * transaction that either wholly succeeds or wholly fails.
 */
export class AddKnownClientsDto {
  @ApiProperty({ type: [KnownClientEntryDto], minItems: 1, maxItems: 500 })
  @IsArray({ message: i18nValidationMessage('validation.pattern') })
  @ArrayMinSize(1, { message: i18nValidationMessage('validation.min') })
  @ArrayMaxSize(500, { message: i18nValidationMessage('validation.max') })
  @ValidateNested({ each: true })
  @Type(() => KnownClientEntryDto)
  clients: KnownClientEntryDto[];
}

export class KnownClientResponse {
  @ApiProperty() id: string;
  @ApiProperty() phone: string;
  @ApiProperty({ type: String, nullable: true }) label: string | null;
  @ApiProperty({
    description:
      'Only suppresses commission for bookings made AFTER this moment.',
  })
  registeredAt: Date;

  static fromEntity(entity: ProviderKnownClient): KnownClientResponse {
    return {
      id: entity.id,
      phone: entity.phone,
      label: entity.label,
      registeredAt: entity.registeredAt,
    };
  }
}

export class AddKnownClientsResponse {
  @ApiProperty({ description: 'How many entries the request contained.' })
  requested: number;

  @ApiProperty({
    description:
      'How many were genuinely new. Re-importing an existing number keeps ' +
      'its original registration date, so it is not counted here.',
  })
  added: number;
}
