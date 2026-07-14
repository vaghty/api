import { ApiProperty } from '@nestjs/swagger';

export class AdminProviderCancellationCount {
  @ApiProperty() providerId: string;
  @ApiProperty() count: number;
}

/**
 * The day-one KPI dashboard (docs/roadmap.md §15/§13): bookings created,
 * completion/no-show rates, payment success rate, per-provider cancellation
 * counts (the fraud-watch signal), and open dispute count. Every rate is a
 * plain percentage number (0-100), not a fraction, and `0` whenever its
 * denominator is empty (no terminal-state reservations / no payments in the
 * window) rather than NaN or null.
 */
export class AdminMetricsResponse {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty() bookingsCreated: number;
  @ApiProperty() completionRatePercent: number;
  @ApiProperty() noShowRateClientPercent: number;
  @ApiProperty() noShowRateProviderPercent: number;
  @ApiProperty() paymentSuccessRatePercent: number;

  @ApiProperty({
    description:
      'Point-in-time count of currently-open disputes — not scoped to [from,to).',
  })
  openDisputeCount: number;

  @ApiProperty({ type: [AdminProviderCancellationCount] })
  providerCancellations: AdminProviderCancellationCount[];

  static build(
    input: Omit<AdminMetricsResponse, 'build'>,
  ): AdminMetricsResponse {
    return { ...input };
  }
}
