import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsISO8601, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { PaymentStatus } from '../../../common/enums';

/** Query for GET /admin/payments. No new response DTO — reuses payments/dto/payment.response.ts as-is. */
export class ListAdminPaymentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PaymentStatus })
  @IsOptional()
  @IsEnum(PaymentStatus, { message: i18nValidationMessage('validation.enum') })
  status?: PaymentStatus;

  @ApiPropertyOptional({
    description: 'ISO 8601 instant, inclusive lower bound (by createdAt).',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  from?: string;

  @ApiPropertyOptional({
    description: 'ISO 8601 instant, inclusive upper bound (by createdAt).',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  to?: string;
}
