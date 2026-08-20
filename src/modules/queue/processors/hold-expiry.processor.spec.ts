import { HoldExpiryProcessor } from './hold-expiry.processor';
import { ReservationStateMachine } from '../../reservations/reservation-state.machine';
import { ReservationStatus } from '../../../common/enums';

function makeDeps() {
  const dataSource = {
    transaction: jest.fn(async (cb: (em: unknown) => unknown) => cb({})),
  };
  const reservationRepository = {
    lockById: jest.fn(),
    save: jest.fn((r: unknown) => Promise.resolve(r)),
  };
  const slotLock = { release: jest.fn() };
  return { dataSource, reservationRepository, slotLock };
}

function makeProcessor(deps: ReturnType<typeof makeDeps>): HoldExpiryProcessor {
  return new HoldExpiryProcessor(
    deps.dataSource as never,
    deps.reservationRepository as never,
    new ReservationStateMachine(),
    deps.slotLock as never,
  );
}

function makeJob(reservationId: string) {
  return { data: { reservationId } } as never;
}

describe('HoldExpiryProcessor', () => {
  it('a vanished reservation is a silent no-op', async () => {
    const deps = makeDeps();
    deps.reservationRepository.lockById.mockResolvedValue(null);
    const processor = makeProcessor(deps);

    await processor.process(makeJob('res-1'));
    expect(deps.slotLock.release).not.toHaveBeenCalled();
  });

  it('a reservation already confirmed (payment won the race) is a no-op', async () => {
    const deps = makeDeps();
    deps.reservationRepository.lockById.mockResolvedValue({
      status: ReservationStatus.CONFIRMED,
    });
    const processor = makeProcessor(deps);

    await processor.process(makeJob('res-1'));
    expect(deps.slotLock.release).not.toHaveBeenCalled();
  });

  it('a still-held reservation is expired to cancelled_client and the slot lock released', async () => {
    const deps = makeDeps();
    const reservation = {
      id: 'res-1',
      providerId: 'provider-1',
      startTime: new Date('2026-08-10T09:00:00Z'),
      status: ReservationStatus.HELD,
      cancelledBy: null,
      cancelledAt: null,
      outcomeRecordedAt: null,
    };
    deps.reservationRepository.lockById.mockResolvedValue(reservation);
    const processor = makeProcessor(deps);

    await processor.process(makeJob('res-1'));

    expect(reservation.status).toBe(ReservationStatus.CANCELLED_CLIENT);
    expect(deps.slotLock.release).toHaveBeenCalledWith(
      'provider-1',
      reservation.startTime,
      'res-1',
    );
  });
});
