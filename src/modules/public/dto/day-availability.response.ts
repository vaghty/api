import { ApiProperty } from '@nestjs/swagger';
import {
  DayAvailability,
  UtcInterval,
} from '../../availability/availability.calculator';

/** One [start, end) UTC instant range, serialized as ISO 8601 strings — the wire format for every interval below. */
export class UtcIntervalResponse {
  @ApiProperty() start: string;

  @ApiProperty() end: string;

  static fromInterval(interval: UtcInterval): UtcIntervalResponse {
    return {
      start: interval.start.toISOString(),
      end: interval.end.toISOString(),
    };
  }
}

/**
 * GET /public/providers/:username/availability?date=YYYY-MM-DD — the raw
 * open/busy/free breakdown for one calendar day, straight off
 * AvailabilityService.computeDay (Phase 8). Instants are UTC; the frontend is
 * responsible for rendering them Tehran-local (docs/roadmap.md §C.2 — instant
 * storage/transport in UTC, timezone conversion only at the presentation
 * edge). `open`/`busy` are still returned even when `free` is forced empty by
 * the booking horizon, so the UI can explain *why* a far-future day isn't
 * bookable rather than just showing a blank calendar.
 */
export class DayAvailabilityResponse {
  @ApiProperty({ example: '2026-08-20' }) date: string;

  @ApiProperty({ type: () => UtcIntervalResponse, isArray: true })
  open: UtcIntervalResponse[];

  @ApiProperty({ type: () => UtcIntervalResponse, isArray: true })
  busy: UtcIntervalResponse[];

  @ApiProperty({ type: () => UtcIntervalResponse, isArray: true })
  free: UtcIntervalResponse[];

  static build(
    date: string,
    availability: DayAvailability,
  ): DayAvailabilityResponse {
    return {
      date,
      open: availability.open.map((i) => UtcIntervalResponse.fromInterval(i)),
      busy: availability.busy.map((i) => UtcIntervalResponse.fromInterval(i)),
      free: availability.free.map((i) => UtcIntervalResponse.fromInterval(i)),
    };
  }
}
