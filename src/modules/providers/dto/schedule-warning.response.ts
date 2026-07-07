import { ApiProperty } from '@nestjs/swagger';

/**
 * A non-blocking heads-up that an already-confirmed reservation no longer
 * fits the schedule the provider just saved (a new working-hours template or
 * a new one-off exception). Per docs/roadmap.md Phase 7.4/7.5: real providers
 * change their hours; existing paid bookings stand regardless — this is
 * advisory only, surfaced so the UI can flag it, never something that blocks
 * the save or cancels the booking itself.
 */
export class ScheduleWarning {
  @ApiProperty() reservationId: string;

  @ApiProperty() startTime: Date;
}
