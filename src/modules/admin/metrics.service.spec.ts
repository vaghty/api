import { MetricsService } from './metrics.service';
import { ReservationStatus } from '../../common/enums';

function makeDeps() {
  const reservationRepository = { getMetrics: jest.fn() };
  const paymentRepository = { getSuccessRate: jest.fn() };
  const disputeRepository = { countOpen: jest.fn().mockResolvedValue(0) };
  return { reservationRepository, paymentRepository, disputeRepository };
}

function makeService(deps: ReturnType<typeof makeDeps>): MetricsService {
  return new MetricsService(
    deps.reservationRepository as never,
    deps.paymentRepository as never,
    deps.disputeRepository as never,
  );
}

describe('MetricsService', () => {
  it('computes rates as percentages of the terminal-status count, not of totalCreated', async () => {
    const deps = makeDeps();
    deps.reservationRepository.getMetrics.mockResolvedValue({
      totalCreated: 20,
      byStatus: {
        [ReservationStatus.HELD]: 5, // not terminal — excluded from the denominator
        [ReservationStatus.COMPLETED]: 6,
        [ReservationStatus.NO_SHOW_CLIENT]: 2,
        [ReservationStatus.NO_SHOW_PROVIDER]: 1,
        [ReservationStatus.CANCELLED_CLIENT]: 1,
        [ReservationStatus.CANCELLED_PROVIDER]: 0,
      },
      providerCancellations: [],
    });
    deps.paymentRepository.getSuccessRate.mockResolvedValue({
      ratePercent: 92.5,
    });
    const service = makeService(deps);

    const result = await service.getMetrics({
      from: '2026-08-01',
      to: '2026-09-01',
    });

    // terminal count = 6+2+1+1+0 = 10 (HELD excluded)
    expect(result.bookingsCreated).toBe(20);
    expect(result.completionRatePercent).toBe(60); // 6/10
    expect(result.noShowRateClientPercent).toBe(20); // 2/10
    expect(result.noShowRateProviderPercent).toBe(10); // 1/10
    expect(result.paymentSuccessRatePercent).toBe(92.5);
  });

  it('a zero terminal-status count produces 0% rates, never NaN or a division error', async () => {
    const deps = makeDeps();
    deps.reservationRepository.getMetrics.mockResolvedValue({
      totalCreated: 3,
      byStatus: { [ReservationStatus.HELD]: 3 }, // all still in-flight, zero terminal
      providerCancellations: [],
    });
    deps.paymentRepository.getSuccessRate.mockResolvedValue({ ratePercent: 0 });
    const service = makeService(deps);

    const result = await service.getMetrics({
      from: '2026-08-01',
      to: '2026-09-01',
    });

    expect(result.completionRatePercent).toBe(0);
    expect(result.noShowRateClientPercent).toBe(0);
    expect(result.noShowRateProviderPercent).toBe(0);
  });

  it('openDisputeCount is a point-in-time snapshot, independent of the [from,to) window', async () => {
    const deps = makeDeps();
    deps.reservationRepository.getMetrics.mockResolvedValue({
      totalCreated: 0,
      byStatus: {},
      providerCancellations: [],
    });
    deps.paymentRepository.getSuccessRate.mockResolvedValue({ ratePercent: 0 });
    deps.disputeRepository.countOpen.mockResolvedValue(7);
    const service = makeService(deps);

    const result = await service.getMetrics({
      from: '2020-01-01',
      to: '2020-01-02',
    });

    expect(result.openDisputeCount).toBe(7);
    expect(deps.disputeRepository.countOpen).toHaveBeenCalledWith();
  });

  it('passes providerCancellations through unchanged (the fraud-watch signal)', async () => {
    const deps = makeDeps();
    deps.reservationRepository.getMetrics.mockResolvedValue({
      totalCreated: 0,
      byStatus: {},
      providerCancellations: [{ providerId: 'provider-1', count: 5 }],
    });
    deps.paymentRepository.getSuccessRate.mockResolvedValue({ ratePercent: 0 });
    const service = makeService(deps);

    const result = await service.getMetrics({
      from: '2026-08-01',
      to: '2026-09-01',
    });

    expect(result.providerCancellations).toEqual([
      { providerId: 'provider-1', count: 5 },
    ]);
  });
});
