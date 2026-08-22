import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { SettlementRequestStatus } from '../../../common/enums';

export class ListAdminSettlementRequestsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: SettlementRequestStatus })
  @IsOptional()
  @IsEnum(SettlementRequestStatus, {
    message: i18nValidationMessage('validation.enum'),
  })
  status?: SettlementRequestStatus;
}
