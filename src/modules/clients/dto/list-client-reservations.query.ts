import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../../common/dto/pagination.query';
import { ReservationStatus } from '../../../common/enums';

/**
 * Query for GET /clients/me/reservations. Extends the shared pagination DTO
 * rather than re-declaring page/limit. `status` is a dedicated, validated
 * field (not a raw @Query('status') param) so the global ValidationPipe
 * rejects an unknown status value as VALIDATION_ERROR instead of silently
 * passing it through to the repository query.
 */
export class ListClientReservationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ReservationStatus })
  @IsOptional()
  @IsEnum(ReservationStatus, {
    message: i18nValidationMessage('validation.enum'),
  })
  status?: ReservationStatus;
}
