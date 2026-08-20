import { AvailabilityService } from './availability.service';
import { WorkingHoursRepository } from '../providers/repositories/working-hours.repository';
import { ExceptionRepository } from '../providers/repositories/exception.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { ExceptionType } from '../../common/enums';

const CONFIG_VALUES: Record<string, number> = {
  'booking.maxBookingHorizonDays': 60,
  'booking.bufferMinutesDefault': 0,
  'booking.minLeadTimeMinutes': 0,
};

function makeConfig(overrides: Record<string, number> = {}) {
  const values = { ...CONFIG_VALUES, ...overrides };
  return { getOrThrow: jest.fn((key: string) => values[key]) };
}

function makeRepos() {
  return {
    workingHoursRepository: {
      listByProvider: jest.fn().mockResolvedValue([]),
    } as unknown as WorkingHoursRepository,
    exceptionRepository: {
      listByDate: jest.fn().mockResolvedValue([]),
    } as unknown as ExceptionRepository,
    reservationRepository: {
      findManyOverlapping: jest.fn().mockResolvedValue([]),
    } as unknown as ReservationRepository,
  };
}

describe('AvailabilityService', () => {
  const REAL_NOW = new Date('2026-08-01T00:00:00Z'); // 2026-08-01 03:30 Tehran

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(REAL_NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('computeDay — date-range guard', () => {
    it('an unparsable date string throws VALIDATION_ERROR', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig() as never,
      );
      await expect(
        service.computeDay('provider-1', 'not-a-date'),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('a date before today (Tehran) throws DATE_OUT_OF_RANGE', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig() as never,
      );
      await expect(
        service.computeDay('provider-1', '2020-01-01'),
      ).rejects.toMatchObject({ code: 'DATE_OUT_OF_RANGE' });
    });

    it('a date beyond today + horizonDays throws DATE_OUT_OF_RANGE', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig({ 'booking.maxBookingHorizonDays': 5 }) as never,
      );
      await expect(
        service.computeDay('provider-1', '2026-09-01'),
      ).rejects.toMatchObject({ code: 'DATE_OUT_OF_RANGE' });
    });

    it('today itself and today+horizonDays are both in range (no throw)', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig({ 'booking.maxBookingHorizonDays': 5 }) as never,
      );
      await expect(
        service.computeDay('provider-1', '2026-08-01'),
      ).resolves.toBeDefined();
      await expect(
        service.computeDay('provider-1', '2026-08-06'),
      ).resolves.toBeDefined();
    });
  });

  describe('computeDay — repository wiring', () => {
    it('maps repo rows into the calculator input and widens the reservation query by +/-1 Tehran day', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      (workingHoursRepository.listByProvider as jest.Mock).mockResolvedValue([
        { dayOfWeek: 6, startTime: '09:00', endTime: '17:00' }, // 2026-08-01 is a Saturday -> dayOfWeek 6
      ]);
      (exceptionRepository.listByDate as jest.Mock).mockResolvedValue([
        { startTime: null, endTime: null, type: ExceptionType.DAY_OFF },
      ]);

      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig() as never,
      );

      const result = await service.computeDay('provider-1', '2026-08-01');
      // A DAY_OFF exception empties the day regardless of the template row above.
      expect(result.open).toEqual([]);

      expect(reservationRepository.findManyOverlapping).toHaveBeenCalledWith(
        'provider-1',
        expect.any(Date),
        expect.any(Date),
      );
      const [, queryStart, queryEnd] = (
        reservationRepository.findManyOverlapping as jest.Mock
      ).mock.calls[0];
      // Widened window spans at least 3 Tehran days (yesterday through tomorrow).
      const spanMs = queryEnd.getTime() - queryStart.getTime();
      expect(spanMs).toBeGreaterThanOrEqual(3 * 24 * 60 * 60 * 1000 - 1000);
    });
  });

  describe('validateSlot', () => {
    it('an invalid startUtc Date fails the date conversion and throws SLOT_UNAVAILABLE without touching repos', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig() as never,
      );
      await expect(
        service.validateSlot('provider-1', new Date(NaN), 30),
      ).rejects.toMatchObject({ code: 'SLOT_UNAVAILABLE' });
      expect(workingHoursRepository.listByProvider).not.toHaveBeenCalled();
    });

    it('a slot outside every free interval throws SLOT_UNAVAILABLE', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      (workingHoursRepository.listByProvider as jest.Mock).mockResolvedValue(
        [],
      );
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig() as never,
      );
      await expect(
        service.validateSlot(
          'provider-1',
          new Date('2026-08-01T09:00:00Z'),
          30,
        ),
      ).rejects.toMatchObject({ code: 'SLOT_UNAVAILABLE' });
    });

    it('a slot inside a free interval resolves without throwing', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      (workingHoursRepository.listByProvider as jest.Mock).mockResolvedValue([
        { dayOfWeek: 6, startTime: '09:00', endTime: '17:00' },
      ]);
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig() as never,
      );
      const start = new Date('2026-08-01T06:00:00Z'); // 09:30 Tehran, inside 09:00-17:00
      await expect(
        service.validateSlot('provider-1', start, 30),
      ).resolves.toBeUndefined();
    });
  });

  describe('findNextAvailable', () => {
    it('returns null when nothing is ever open (delegates through to the pure scanner)', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      (workingHoursRepository.listByProvider as jest.Mock).mockResolvedValue(
        [],
      );
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig({ 'booking.maxBookingHorizonDays': 2 }) as never,
      );
      const result = await service.findNextAvailable('provider-1', 30);
      expect(result).toBeNull();
    });

    it('finds the first fitting slot when the template is open', async () => {
      const {
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
      } = makeRepos();
      (workingHoursRepository.listByProvider as jest.Mock).mockResolvedValue(
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
          dayOfWeek: d,
          startTime: '09:00',
          endTime: '17:00',
        })),
      );
      const service = new AvailabilityService(
        workingHoursRepository,
        exceptionRepository,
        reservationRepository,
        makeConfig() as never,
      );
      const result = await service.findNextAvailable('provider-1', 30);
      expect(result).not.toBeNull();
    });
  });
});
