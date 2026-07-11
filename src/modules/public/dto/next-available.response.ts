import { ApiProperty } from '@nestjs/swagger';

/**
 * GET /public/providers/:username/next-available?durationMin= — powers the
 * "jump to next free slot" button (docs/uranium.md §4 step 4). `startTime` is
 * an ISO 8601 UTC instant, or null once AvailabilityService.findNextAvailable
 * exhausts the booking horizon with nothing fitting.
 */
export class NextAvailableResponse {
  @ApiProperty({ type: String, nullable: true })
  startTime: string | null;

  static build(startTime: Date | null): NextAvailableResponse {
    return { startTime: startTime ? startTime.toISOString() : null };
  }
}
