import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { ProviderStatus } from '../../../common/enums';

/**
 * Query for GET /admin/providers. `status` is deliberately optional here
 * (not defaulted in the DTO) — "no filter supplied" and "default to
 * pending" are different semantics, and the product default (the review
 * queue) is a business decision AdminService applies, not a validation
 * concern.
 */
export class ListAdminProvidersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ProviderStatus,
    description: 'Defaults to pending when omitted.',
  })
  @IsOptional()
  @IsEnum(ProviderStatus, { message: i18nValidationMessage('validation.enum') })
  status?: ProviderStatus;
}
