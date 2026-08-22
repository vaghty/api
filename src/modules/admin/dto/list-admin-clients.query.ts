import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';

/** The admin client directory's filter. Same search grammar as the provider CRM. */
export class ListAdminClientsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    maxLength: 80,
    description: 'Case-insensitive substring match on name and phone.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(80, { message: i18nValidationMessage('validation.maxLength') })
  q?: string;
}
