import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsISO8601, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { ReservationStatus } from '../../../common/enums';

/**
 * Query for GET /providers/me/reservations. `from`/`to` are independently
 * optional (see ReservationRepository.listForProviderCalendar) so a provider
 * can view "everything upcoming" or "everything so far" without supplying a
 * synthetic opposite bound.
 */
export class ListProviderReservationsQueryDto extends PaginationQueryDto {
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
}
