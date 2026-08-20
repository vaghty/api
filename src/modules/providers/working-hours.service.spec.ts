import { WorkingHoursService } from './working-hours.service';
import { Reservation } from '../reservations/entities/reservation.entity';
import { ReservationStatus } from '../../common/enums';

function makeDeps() {
  const workingHoursRepository = {
    listByProvider: jest.fn().mockResolvedValue([]),
    replaceAllForProvider: jest.fn(),
  };
  const reservationRepository = {
    findManyOverlapping: jest.fn().mockResolvedValue([]),
  };
  const dataSource = {
    transaction: jest.fn(async (cb: (em: unknown) => unknown) => cb({})),
  };
  const config = {
    getOrThrow: jest.fn().mockReturnValue(60),
  };
  return { workingHoursRepository, reservationRepository, dataSource, config };
}

function makeService(deps: ReturnType<typeof makeDeps>): WorkingHoursService {
  return new WorkingHoursService(
    deps.workingHoursRepository as never,
    deps.reservationRepository as never,
    deps.dataSource as never,
    deps.config as never,
  );
}

describe('WorkingHoursService', () => {
  afterEach(() => jest.useRealTimers());

  describe('put — validation before any DB write', () => {
    it('startTime >= endTime -> VALIDATION_ERROR, transaction never opened', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.put('provider-1', {
          ranges: [{ dayOfWeek: 1, startTime: '13:00', endTime: '09:00' }],
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(deps.dataSource.transaction).not.toHaveBeenCalled();
    });

    it('overlapping same-day ranges -> WORKING_HOURS_OVERLAP, transaction never opened', async () => {
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.put('provider-1', {
          ranges: [
            { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
            { dayOfWeek: 1, startTime: '12:00', endTime: '15:00' },
          ],
        }),
      ).rejects.toMatchObject({ code: 'WORKING_HOURS_OVERLAP' });
      expect(deps.dataSource.transaction).not.toHaveBeenCalled();
    });

    it('a split day (non-overlapping ranges on the same day) is valid', async () => {
      const deps = makeDeps();
      deps.workingHoursRepository.replaceAllForProvider.mockResolvedValue([]);
      const service = makeService(deps);
      await expect(
        service.put('provider-1', {
          ranges: [
            { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
            { dayOfWeek: 1, startTime: '15:00', endTime: '20:00' },
          ],
        }),
      ).resolves.toBeDefined();
      expect(
        deps.workingHoursRepository.replaceAllForProvider,
      ).toHaveBeenCalledWith(
        'provider-1',
        expect.any(Array),
        expect.anything(),
      );
    });

    it('the SAME ranges on DIFFERENT days never collide', async () => {
      const deps = makeDeps();
      deps.workingHoursRepository.replaceAllForProvider.mockResolvedValue([]);
      const service = makeService(deps);
      await expect(
        service.put('provider-1', {
          ranges: [
            { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
            { dayOfWeek: 2, startTime: '09:00', endTime: '13:00' },
          ],
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('get', () => {
    it('groups repository rows into the fixed 7-day shape', async () => {
      const deps = makeDeps();
      deps.workingHoursRepository.listByProvider.mockResolvedValue([
        { id: 'wh-1', dayOfWeek: 3, startTime: '09:00', endTime: '17:00' },
      ]);
      const service = makeService(deps);
      const result = await service.get('provider-1');
      expect(result).toHaveLength(7);
      expect(result[3].ranges).toHaveLength(1);
      expect(result[0].ranges).toHaveLength(0);
    });
  });

  describe('put — non-blocking schedule warnings', () => {
    it('a confirmed reservation that still fits the new template produces no warning', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-01T00:00:00Z'));
      const deps = makeDeps();
      deps.workingHoursRepository.replaceAllForProvider.mockResolvedValue([]);
      // 2026-08-10 09:00-09:30 UTC is 12:30-13:00 Tehran, a Monday (dayOfWeek 1).
      const reservation = {
        id: 'res-1',
        startTime: new Date('2026-08-10T09:00:00Z'),
        endTime: new Date('2026-08-10T09:30:00Z'),
      } as Reservation;
      deps.reservationRepository.findManyOverlapping.mockResolvedValue([
        reservation,
      ]);
      const service = makeService(deps);

      const result = await service.put('provider-1', {
        ranges: [{ dayOfWeek: 1, startTime: '09:00', endTime: '17:00' }],
      });

      expect(result.warnings).toEqual([]);
      expect(
        deps.reservationRepository.findManyOverlapping,
      ).toHaveBeenCalledWith('provider-1', expect.any(Date), expect.any(Date), [
        ReservationStatus.CONFIRMED,
      ]);
    });

    it('a confirmed reservation no longer covered by the new template on its weekday IS a warning', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-01T00:00:00Z'));
      const deps = makeDeps();
      deps.workingHoursRepository.replaceAllForProvider.mockResolvedValue([]);
      const reservation = {
        id: 'res-1',
        startTime: new Date('2026-08-10T09:00:00Z'), // Monday, 12:30 Tehran
        endTime: new Date('2026-08-10T09:30:00Z'),
      } as Reservation;
      deps.reservationRepository.findManyOverlapping.mockResolvedValue([
        reservation,
      ]);
      const service = makeService(deps);

      // New template closes Mondays entirely (no dayOfWeek: 1 row).
      const result = await service.put('provider-1', {
        ranges: [{ dayOfWeek: 2, startTime: '09:00', endTime: '17:00' }],
      });

      expect(result.warnings).toEqual([
        { reservationId: 'res-1', startTime: reservation.startTime },
      ]);
    });
  });
});
