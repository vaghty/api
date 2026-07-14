import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsISO8601, IsOptional, IsUUID } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { ReservationStatus } from '../../../common/enums';

/**
 * Query for GET /admin/reservations. All filters independently optional —
 * an admin may want "everything for one provider" or "everything in a date
 * range" without supplying every dimension, mirroring
 * ListProviderReservationsQueryDto's own from/to shape plus an admin-only
 * providerId filter (an admin is never scoped to one provider by auth alone).
 */
export class ListAdminReservationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'ISO 8601 instant, inclusive lower bound.',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  from?: string;

  @ApiPropertyOptional({
    description: 'ISO 8601 instant, inclusive upper bound.',
  })
  @IsOptional()
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  to?: string;

  @ApiPropertyOptional({ enum: ReservationStatus })
  @IsOptional()
  @IsEnum(ReservationStatus, {
    message: i18nValidationMessage('validation.enum'),
  })
  status?: ReservationStatus;

  @ApiPropertyOptional({ description: 'Filter to one provider.' })
  @IsOptional()
  @IsUUID('4', { message: i18nValidationMessage('validation.pattern') })
  providerId?: string;
}
