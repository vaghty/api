import { ExceptionsService } from './exceptions.service';
import { Reservation } from '../reservations/entities/reservation.entity';
import { ExceptionType, ReservationStatus } from '../../common/enums';

function makeDeps() {
  const exceptionRepository = {
    listUpcoming: jest.fn().mockResolvedValue([]),
    insert: jest.fn(),
    findOwned: jest.fn(),
    remove: jest.fn(),
  };
  const reservationRepository = {
    findManyOverlapping: jest.fn().mockResolvedValue([]),
  };
  return { exceptionRepository, reservationRepository };
}

function makeService(deps: ReturnType<typeof makeDeps>): ExceptionsService {
  return new ExceptionsService(
    deps.exceptionRepository as never,
    deps.reservationRepository as never,
  );
}

describe('ExceptionsService', () => {
  afterEach(() => jest.useRealTimers());

  describe('create — EXCEPTION_IN_PAST uses Tehran-local "today", not UTC', () => {
    it('a date equal to Tehran-today is accepted (not "in the past")', async () => {
      // 2026-08-10T21:00:00Z is already 2026-08-11 00:30 in Tehran (UTC+3:30)
      // — Tehran's calendar day has already rolled over while UTC's hasn't.
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T21:00:00Z'));
      const deps = makeDeps();
      deps.exceptionRepository.insert.mockResolvedValue({
        id: 'exc-1',
        providerId: 'provider-1',
        date: '2026-08-11',
        type: ExceptionType.DAY_OFF,
        startTime: null,
        endTime: null,
        note: null,
      });
      const service = makeService(deps);

      // 2026-08-11 is "today" in Tehran at this instant, even though it's
      // still 2026-08-10 in UTC — proving the comparison is Tehran-local.
      await expect(
        service.create('provider-1', {
          date: '2026-08-11',
          type: ExceptionType.DAY_OFF,
        }),
      ).resolves.toBeDefined();
    });

    it('a date that is yesterday in Tehran (but still "today" by UTC) is rejected', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-10T21:00:00Z')); // Tehran: 2026-08-11 00:30
      const deps = makeDeps();
      const service = makeService(deps);

      await expect(
        service.create('provider-1', {
          date: '2026-08-10',
          type: ExceptionType.DAY_OFF,
        }),
      ).rejects.toMatchObject({ code: 'EXCEPTION_IN_PAST' });
    });
  });

  describe('create — time-consistency validation', () => {
    it('day_off with a startTime set -> VALIDATION_ERROR', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-01T00:00:00Z'));
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.create('provider-1', {
          date: '2026-09-01',
          type: ExceptionType.DAY_OFF,
          startTime: '09:00',
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('custom_block missing endTime -> VALIDATION_ERROR', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-01T00:00:00Z'));
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.create('provider-1', {
          date: '2026-09-01',
          type: ExceptionType.CUSTOM_BLOCK,
          startTime: '09:00',
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('custom_block with startTime >= endTime -> VALIDATION_ERROR', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-01T00:00:00Z'));
      const deps = makeDeps();
      const service = makeService(deps);
      await expect(
        service.create('provider-1', {
          date: '2026-09-01',
          type: ExceptionType.CUSTOM_BLOCK,
          startTime: '13:00',
          endTime: '09:00',
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  });

  describe('create — non-blocking schedule warnings', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-08-01T00:00:00Z'));
    });

    it('day_off flags every confirmed reservation that day, unconditionally', async () => {
      const deps = makeDeps();
      deps.exceptionRepository.insert.mockResolvedValue({
        id: 'exc-1',
        providerId: 'provider-1',
        date: '2026-09-01',
        type: ExceptionType.DAY_OFF,
        startTime: null,
        endTime: null,
        note: null,
      });
      const reservation = {
        id: 'res-1',
        startTime: new Date('2026-09-01T09:00:00Z'),
        endTime: new Date('2026-09-01T09:30:00Z'),
      } as Reservation;
      deps.reservationRepository.findManyOverlapping.mockResolvedValue([
        reservation,
      ]);
      const service = makeService(deps);

      const result = await service.create('provider-1', {
        date: '2026-09-01',
        type: ExceptionType.DAY_OFF,
      });

      expect(result.warnings).toEqual([
        { reservationId: 'res-1', startTime: reservation.startTime },
      ]);
      expect(
        deps.reservationRepository.findManyOverlapping,
      ).toHaveBeenCalledWith('provider-1', expect.any(Date), expect.any(Date), [
        ReservationStatus.CONFIRMED,
      ]);
    });

    it('custom_block only flags reservations that actually overlap the blocked window', async () => {
      const deps = makeDeps();
      deps.exceptionRepository.insert.mockResolvedValue({
        id: 'exc-1',
        providerId: 'provider-1',
        date: '2026-09-01',
        type: ExceptionType.CUSTOM_BLOCK,
        startTime: '12:00',
        endTime: '13:00',
        note: null,
      });
      const overlapping = {
        id: 'res-overlap',
        startTime: new Date('2026-09-01T08:45:00Z'), // 12:15 Tehran, inside the 12:00-13:00 block
        endTime: new Date('2026-09-01T09:15:00Z'),
      } as Reservation;
      const nonOverlapping = {
        id: 'res-clear',
        startTime: new Date('2026-09-01T05:00:00Z'), // 08:30 Tehran, well outside the block
        endTime: new Date('2026-09-01T05:30:00Z'),
      } as Reservation;
      deps.reservationRepository.findManyOverlapping.mockResolvedValue([
        overlapping,
        nonOverlapping,
      ]);
      const service = makeService(deps);

      const result = await service.create('provider-1', {
        date: '2026-09-01',
        type: ExceptionType.CUSTOM_BLOCK,
        startTime: '12:00',
        endTime: '13:00',
      });

      expect(result.warnings).toEqual([
        { reservationId: 'res-overlap', startTime: overlapping.startTime },
      ]);
    });
  });

  describe('remove', () => {
    it('not owned -> NOT_FOUND', async () => {
      const deps = makeDeps();
      deps.exceptionRepository.findOwned.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(service.remove('provider-1', 'exc-x')).rejects.toMatchObject(
        {
          code: 'NOT_FOUND',
        },
      );
    });

    it('owned -> removed', async () => {
      const deps = makeDeps();
      deps.exceptionRepository.findOwned.mockResolvedValue({ id: 'exc-1' });
      const service = makeService(deps);
      await service.remove('provider-1', 'exc-1');
      expect(deps.exceptionRepository.remove).toHaveBeenCalledWith('exc-1');
    });
  });
});
