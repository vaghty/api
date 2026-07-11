import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601 } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Body for POST /reservations/:id/reschedule. Only the new start time moves
 * — the service selection is carried over verbatim from the original
 * booking's line-item snapshots (docs/roadmap.md §11.4).
 */
export class RescheduleReservationDto {
  @ApiProperty({ example: '2026-07-16T09:30:00.000Z' })
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  newStartTime: string;
}
