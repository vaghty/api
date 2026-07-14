import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { DisputeResolution } from '../../../common/enums';

/** Body for PATCH /admin/disputes/:id/resolve. */
export class ResolveDisputeDto {
  @ApiProperty({ enum: DisputeResolution })
  @IsEnum(DisputeResolution, {
    message: i18nValidationMessage('validation.enum'),
  })
  resolution: DisputeResolution;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(1000, { message: i18nValidationMessage('validation.maxLength') })
  note?: string;
}
