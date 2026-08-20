import { OutcomeDefaultProcessor } from './outcome-default.processor';
import { ReservationStateMachine } from '../../reservations/reservation-state.machine';
import { ReservationStatus } from '../../../common/enums';

function makeDeps() {
  const dataSource = {
    transaction: jest.fn(async (cb: (em: unknown) => unknown) => cb({})),
  };
  const escrowReleaseProducer = { schedule: jest.fn(), cancel: jest.fn() };
  const reservationRepository = {
    findById: jest.fn().mockResolvedValue(null),
    lockById: jest.fn(),
    save: jest.fn((r: unknown) => Promise.resolve(r)),
  };
  return { escrowReleaseProducer, dataSource, reservationRepository };
}

function makeProcessor(
  deps: ReturnType<typeof makeDeps>,
): OutcomeDefaultProcessor {
  return new OutcomeDefaultProcessor(
    deps.dataSource as never,
    deps.reservationRepository as never,
    new ReservationStateMachine(),
    deps.escrowReleaseProducer as never,
  );
}

function makeJob(reservationId: string) {
  return { data: { reservationId } } as never;
}

describe('OutcomeDefaultProcessor', () => {
  afterEach(() => jest.useRealTimers());

  it('a vanished reservation is a no-op', async () => {
    const deps = makeDeps();
    deps.reservationRepository.lockById.mockResolvedValue(null);
    const processor = makeProcessor(deps);
    await expect(processor.process(makeJob('res-1'))).resolves.toBeUndefined();
  });

  it('a reservation not CONFIRMED (already resolved) is a no-op', async () => {
    const deps = makeDeps();
    deps.reservationRepository.lockById.mockResolvedValue({
      status: ReservationStatus.COMPLETED,
      endTime: new Date('2026-08-10T09:30:00Z'),
    });
    const processor = makeProcessor(deps);
    await processor.process(makeJob('res-1'));
    expect(deps.reservationRepository.save).not.toHaveBeenCalled();
  });

  it('the defensive endTime-in-the-future check no-ops even a CONFIRMED reservation (should be unreachable in practice)', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-08-10T08:00:00Z'));
    const deps = makeDeps();
    deps.reservationRepository.lockById.mockResolvedValue({
      status: ReservationStatus.CONFIRMED,
      endTime: new Date('2026-08-10T09:30:00Z'), // still in the future
    });
    const processor = makeProcessor(deps);
    await processor.process(makeJob('res-1'));
    expect(deps.reservationRepository.save).not.toHaveBeenCalled();
  });

  it('a CONFIRMED reservation whose end time has passed defaults to completed', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-08-12T10:00:00Z'));
    const deps = makeDeps();
    const reservation = {
      status: ReservationStatus.CONFIRMED,
      endTime: new Date('2026-08-10T09:30:00Z'),
      cancelledBy: null,
      cancelledAt: null,
      outcomeRecordedAt: null,
    };
    deps.reservationRepository.lockById.mockResolvedValue(reservation);
    const processor = makeProcessor(deps);

    await processor.process(makeJob('res-1'));

    expect(reservation.status).toBe(ReservationStatus.COMPLETED);
    expect(deps.reservationRepository.save).toHaveBeenCalled();
  });
});
