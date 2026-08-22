import { ApiProperty } from '@nestjs/swagger';
import { ProviderReservationResponse } from './provider-reservation.response';
import { WorkingHoursDayResponse } from './working-hours.response';
import { ExceptionResponse } from './exception.response';

/**
 * Everything a calendar needs to paint a date range, in one round trip (B6).
 *
 * The shape is not new: providers/src/features/calendar/useAgenda.ts already
 * synthesises exactly this object from three separate calls, precisely so
 * that adopting this endpoint is a change inside that one hook and nothing
 * else. The three member types are the SAME classes the three individual
 * endpoints return — a second "agenda-flavoured reservation" shape would be
 * two things to keep in step for no gain.
 *
 * Unpaginated by design: the 100-row page cap the composed version inherits
 * silently truncates a busy provider's month, and a truncated calendar is
 * worse than a slow one because nothing tells anybody it happened. The bound
 * that makes unpaginated safe is the range length, enforced in the service.
 */
export class AgendaResponse {
  @ApiProperty({ description: 'Echo of the requested lower bound.' })
  from: string;

  @ApiProperty({ description: 'Echo of the requested upper bound.' })
  to: string;

  @ApiProperty({ type: () => ProviderReservationResponse, isArray: true })
  reservations: ProviderReservationResponse[];

  @ApiProperty({
    type: () => WorkingHoursDayResponse,
    isArray: true,
    description: 'Always 7 entries, dayOfWeek 0..6 — the weekly template.',
  })
  workingHours: WorkingHoursDayResponse[];

  @ApiProperty({
    type: () => ExceptionResponse,
    isArray: true,
    description: 'Only the overrides that fall inside the requested range.',
  })
  exceptions: ExceptionResponse[];
}
