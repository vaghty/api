import { Injectable } from '@nestjs/common';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { DisputeRepository } from '../reservations/repositories/dispute.repository';
import { PaymentRepository } from '../payments/repositories/payment.repository';
import { AdminMetricsQueryDto } from './dto/admin-metrics.query';
import { AdminMetricsResponse } from './dto/admin-metrics.response';
import { ReservationStatus } from '../../common/enums';

const TERMINAL_STATUSES: ReservationStatus[] = [
  ReservationStatus.COMPLETED,
  ReservationStatus.NO_SHOW_CLIENT,
  ReservationStatus.NO_SHOW_PROVIDER,
  ReservationStatus.CANCELLED_CLIENT,
  ReservationStatus.CANCELLED_PROVIDER,
];

/**
 * The day-one KPI dashboard (docs/roadmap.md §15/§13): plain SQL
 * aggregates, no business-rule mutation. Shaped from
 * ReservationRepository.getMetrics (a cohort metric keyed off created_at,
 * not outcome date — a booking created near the tail of [from,to) that
 * hasn't happened yet is still HELD/CONFIRMED and is correctly excluded
 * from both the numerator and the terminal-count denominator below, same as
 * any cohort-conversion metric's newest slice always looking under-matured;
 * not a bug) and PaymentRepository.getSuccessRate, per the roadmap's own
 * naming of both methods. openDisputeCount is a point-in-time snapshot,
 * deliberately NOT scoped to [from,to) — "how many need attention right
 * now" doesn't care when a still-open dispute was originally filed.
 */
@Injectable()
export class MetricsService {
  constructor(
    private readonly reservationRepository: ReservationRepository,
    private readonly paymentRepository: PaymentRepository,
    private readonly disputeRepository: DisputeRepository,
  ) {}

  async getMetrics(query: AdminMetricsQueryDto): Promise<AdminMetricsResponse> {
    const range = { from: new Date(query.from), to: new Date(query.to) };

    const [reservationMetrics, paymentSuccessRate, openDisputeCount] =
      await Promise.all([
        this.reservationRepository.getMetrics(range),
        this.paymentRepository.getSuccessRate(range),
        this.disputeRepository.countOpen(),
      ]);

    const terminalCount = TERMINAL_STATUSES.reduce(
      (sum, status) => sum + (reservationMetrics.byStatus[status] ?? 0),
      0,
    );
    const percent = (count: number) =>
      terminalCount === 0 ? 0 : (count / terminalCount) * 100;

    return AdminMetricsResponse.build({
      from: query.from,
      to: query.to,
      bookingsCreated: reservationMetrics.totalCreated,
      completionRatePercent: percent(
        reservationMetrics.byStatus[ReservationStatus.COMPLETED] ?? 0,
      ),
      noShowRateClientPercent: percent(
        reservationMetrics.byStatus[ReservationStatus.NO_SHOW_CLIENT] ?? 0,
      ),
      noShowRateProviderPercent: percent(
        reservationMetrics.byStatus[ReservationStatus.NO_SHOW_PROVIDER] ?? 0,
      ),
      paymentSuccessRatePercent: paymentSuccessRate.ratePercent,
      openDisputeCount,
      providerCancellations: reservationMetrics.providerCancellations,
    });
  }
}
