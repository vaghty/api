import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { ProviderDeeplink } from '../entities/provider-deeplink.entity';

export class CreateDeeplinkDto {
  @ApiPropertyOptional({
    example: 'instagram bio',
    description: 'What the provider calls this link, for their own reporting.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(120, { message: i18nValidationMessage('validation.maxLength') })
  label?: string;
}

export class DeeplinkResponse {
  @ApiProperty() id: string;
  @ApiProperty() token: string;
  @ApiProperty({ type: String, nullable: true }) label: string | null;
  @ApiProperty() clickCount: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  revokedAt: Date | null;

  @ApiProperty({
    description:
      'The shareable URL. Bookings arriving through it never attract commission.',
  })
  url: string;

  static fromEntity(
    entity: ProviderDeeplink,
    publicBaseUrl: string,
    username: string,
  ): DeeplinkResponse {
    return {
      id: entity.id,
      token: entity.token,
      label: entity.label,
      clickCount: entity.clickCount,
      revokedAt: entity.revokedAt,
      url: `${publicBaseUrl}/${username}?ref=${entity.token}`,
    };
  }
}
