import { ApiProperty } from '@nestjs/swagger';

/**
 * The three provider-analytics responses (B1/B2/B3).
 *
 * ── ONE RULE RUNS THROUGH ALL THREE ───────────────────────────────────────
 *
 * Every rate is a basis-point INTEGER, never a float and never a percentage.
 * That is the same rule the money layer already follows (CLAUDE.md:
 * "rates in basis points (10000 = 100%), never percentages or floats"), and
 * it is applied here for the same reason it is applied there: `0.847` and
 * `84.7` and `84.7%` are three renderings of one number that a chart, a
 * tooltip and an export will each guess at differently. 8470 is unambiguous,
 * and the frontend's existing basis-point formatter already handles it.
 *
 * ── AND ONE ABOUT DENOMINATORS ────────────────────────────────────────────
 *
 * `completionRateBp` and `noShowRateBp` share a denominator —
 * `decidedBookings`, the bookings that reached an outcome — and it is
 * returned alongside them rather than left implicit. A completion rate over
 * three bookings and a completion rate over three hundred are different
 * claims, and a screen that cannot tell them apart will show «۰٪ تکمیل» to a
 * provider whose only booking this week has not happened yet.
 */
export class StatsSummaryResponse {
  @ApiProperty({ description: 'Echo of the resolved lower bound (Tehran date).' })
  from: string;

  @ApiProperty({ description: 'Echo of the resolved upper bound (Tehran date).' })
  to: string;

  @ApiProperty({
    description:
      'Bookings whose appointment falls in the window, excluding holds. A ' +
      'hold is an un-checked-out cart, not a booking.',
  })
  bookings: number;

  @ApiProperty({
    description:
      'Bookings that reached an outcome — completed, no-show or cancelled. ' +
      'The denominator of both rates below.',
  })
  decidedBookings: number;

  @ApiProperty() completed: number;
  @ApiProperty() cancelled: number;
  @ApiProperty() noShow: number;

  @ApiProperty({
    description:
      'Gross service price of completed bookings, in Rial. What the client ' +
      'was charged — not what the provider keeps.',
  })
  grossRevenueRial: number;

  @ApiProperty({
    description:
      'What the provider actually keeps, in Rial: the sum of the settlement ' +
      'decisions already recorded, after commission and cancellation splits. ' +
      'Lower than gross, and lags it — a booking settles after its dispute ' +
      'window closes.',
  })
  netEarnedRial: number;

  @ApiProperty({
    description:
      'Mean gross price per completed booking, in Rial. Zero when nothing ' +
      'completed — never null, so a chart never has to branch.',
  })
  averageTicketRial: number;

  @ApiProperty({ description: 'completed / decidedBookings, in basis points.' })
  completionRateBp: number;

  @ApiProperty({
    description: 'Client no-shows / decidedBookings, in basis points.',
  })
  noShowRateBp: number;

  @ApiProperty({
    description:
      "Bookings from a client who had never booked with this provider before — " +
      'ever, not merely within the window.',
  })
  newClientBookings: number;

  @ApiProperty() returningClientBookings: number;
}

export class StatsTimeseriesPointResponse {
  @ApiProperty({
    description:
      'Tehran calendar date at the start of the bucket, YYYY-MM-DD. For ' +
      'bucket=week this is the Monday.',
  })
  bucket: string;

  @ApiProperty() bookings: number;
  @ApiProperty() completed: number;
  @ApiProperty({ description: 'Gross revenue of completed bookings, in Rial.' })
  revenueRial: number;
}

export class StatsTimeseriesResponse {
  @ApiProperty() from: string;
  @ApiProperty() to: string;

  @ApiProperty({ enum: ['day', 'week'] })
  bucket: 'day' | 'week';

  @ApiProperty({
    type: () => StatsTimeseriesPointResponse,
    isArray: true,
    description:
      'Every bucket in the range, zero-filled — a quiet Tuesday is a point ' +
      'at zero, not a missing point. Filling server-side means the chart ' +
      'never has to know the calendar, and two charts on two screens can ' +
      'never disagree about whether a gap is a zero or an absence.',
  })
  points: StatsTimeseriesPointResponse[];
}

export class TopServiceResponse {
  @ApiProperty() serviceId: string;

  @ApiProperty({
    description:
      'The name AS BOOKED, from the line-item snapshot — so a renamed ' +
      'service does not retroactively relabel last month.',
  })
  serviceName: string;

  @ApiProperty() bookings: number;
  @ApiProperty() revenueRial: number;
}

export class HourBucketResponse {
  @ApiProperty({ minimum: 0, maximum: 23, description: 'Tehran wall-clock hour.' })
  hour: number;

  @ApiProperty() bookings: number;
}

export class StatsBreakdownResponse {
  @ApiProperty() from: string;
  @ApiProperty() to: string;

  @ApiProperty({
    type: () => TopServiceResponse,
    isArray: true,
    description: 'Highest-revenue services first, capped at 10.',
  })
  topServices: TopServiceResponse[];

  @ApiProperty({
    type: () => HourBucketResponse,
    isArray: true,
    description:
      'All 24 hours, densified — an hour with no bookings is a zero, so the ' +
      'histogram has a fixed width and the busiest hour is always comparable ' +
      'against the quietest.',
  })
  hourHistogram: HourBucketResponse[];

  @ApiProperty({ description: 'Client no-shows / decided bookings, in basis points.' })
  noShowRateBp: number;

  @ApiProperty({
    description: 'Distinct clients with an appointment in the window.',
  })
  distinctClients: number;

  @ApiProperty({
    description: 'Of those, how many booked more than once in the window.',
  })
  repeatClients: number;

  @ApiProperty({
    description: 'repeatClients / distinctClients, in basis points.',
  })
  repeatClientRateBp: number;
}
