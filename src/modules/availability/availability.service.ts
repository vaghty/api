import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DateTime } from 'luxon';
import { WorkingHoursRepository } from '../providers/repositories/working-hours.repository';
import { ExceptionRepository } from '../providers/repositories/exception.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { TEHRAN_ZONE } from '../providers/utils/tehran-schedule.util';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  ComputeDayInput,
  DayAvailability,
  computeDay,
  findNextAvailable,
  validateSlot,
} from './availability.calculator';

/**
 * The only Nest-facing class in this module: fetches the repository rows the
 * pure calculator needs, injects the real clock and config values, and
 * translates a failed check into the app's DomainException envelope. All
 * actual slot math lives in availability.calculator.ts — this class is
 * deliberately thin so the highest-risk logic in the app stays isolated and
 * independently reasoned about.
 */
@Injectable()
export class AvailabilityService {
  constructor(
    private readonly workingHoursRepository: WorkingHoursRepository,
    private readonly exceptionRepository: ExceptionRepository,
    private readonly reservationRepository: ReservationRepository,
    private readonly config: ConfigService,
  ) {}

  /**
   * Open/busy/free for one calendar date. Rejects dates outside the booking
   * window up front (DATE_OUT_OF_RANGE) — the calculator's own horizon
   * clamp (step 5) still exists independently as defense in depth for any
   * other caller that skips this guard.
   */
  async computeDay(providerId: string, date: string): Promise<DayAvailability> {
    const now = new Date();
    this.assertDateInRange(date, now);
    const input = await this.buildComputeDayInput(providerId, date, now);
    return computeDay(input);
  }

  /**
   * Throws SLOT_UNAVAILABLE unless [startUtc, startUtc+durationMin) fits
   * inside a free interval. A booking can never legitimately span two
   * calendar days (working-hours ranges never cross midnight), so only the
   * single Tehran date derived from startUtc needs to be computed. No
   * separate date-range guard here: a past or beyond-horizon startUtc
   * already fails the pure containment check on its own and correctly
   * surfaces as SLOT_UNAVAILABLE, not DATE_OUT_OF_RANGE (docs/roadmap.md
   * §11.3 step 3 — this is a booking-time check, not a calendar-browsing one).
   */
  async validateSlot(
    providerId: string,
    startUtc: Date,
    durationMin: number,
  ): Promise<void> {
    const now = new Date();
    const date = DateTime.fromJSDate(startUtc, { zone: 'utc' })
      .setZone(TEHRAN_ZONE)
      .toISODate();
    if (!date) {
      throw new DomainException('SLOT_UNAVAILABLE');
    }
    const input = await this.buildComputeDayInput(providerId, date, now);
    if (!validateSlot(input, startUtc, durationMin)) {
      throw new DomainException('SLOT_UNAVAILABLE');
    }
  }

  /** First slot with >= durationMin free, scanning forward from now to the booking horizon. Null if none exists. */
  async findNextAvailable(
    providerId: string,
    durationMin: number,
  ): Promise<Date | null> {
    const now = new Date();
    return findNextAvailable(
      (dateIso) => this.buildComputeDayInput(providerId, dateIso, now),
      durationMin,
      now,
      this.config.getOrThrow<number>('booking.slotGranularityMinutes'),
    );
  }

  /** date < today(Tehran) or date > today(Tehran) + horizonDays. */
  private assertDateInRange(date: string, now: Date): void {
    const parsed = DateTime.fromISO(date, { zone: TEHRAN_ZONE });
    if (!parsed.isValid) {
      throw new DomainException('VALIDATION_ERROR');
    }

    const horizonDays = this.config.getOrThrow<number>(
      'booking.maxBookingHorizonDays',
    );
    const todayTehran = DateTime.fromJSDate(now, { zone: 'utc' })
      .setZone(TEHRAN_ZONE)
      .startOf('day');
    const dateTehran = parsed.startOf('day');
    const horizonEnd = todayTehran.plus({ days: horizonDays });

    if (dateTehran < todayTehran || dateTehran > horizonEnd) {
      throw new DomainException('DATE_OUT_OF_RANGE');
    }
  }

  /**
   * Assembles one day's plain-data input for the pure calculator. The
   * reservation query widens the Tehran day by ±1 day (docs/roadmap.md
   * §8.3) so a reservation straddling midnight is never missed — the extra
   * rows are harmless because computeDay clips busy to `open`, which is
   * already bounded to this single day.
   */
  private async buildComputeDayInput(
    providerId: string,
    date: string,
    nowUtc: Date,
  ): Promise<ComputeDayInput> {
    const dayStart = DateTime.fromISO(date, { zone: TEHRAN_ZONE }).startOf(
      'day',
    );
    const queryStart = dayStart.minus({ days: 1 }).toUTC().toJSDate();
    const queryEnd = dayStart.plus({ days: 2 }).toUTC().toJSDate();

    const [weeklyRows, exceptionRows, reservations] = await Promise.all([
      this.workingHoursRepository.listByProvider(providerId),
      this.exceptionRepository.listByDate(providerId, date),
      this.reservationRepository.findManyOverlapping(
        providerId,
        queryStart,
        queryEnd,
      ),
    ]);

    return {
      date,
      weeklyRanges: weeklyRows.map((r) => ({
        dayOfWeek: r.dayOfWeek,
        startTime: r.startTime,
        endTime: r.endTime,
      })),
      exceptions: exceptionRows.map((e) => ({
        startTime: e.startTime,
        endTime: e.endTime,
        type: e.type,
      })),
      reservations: reservations.map((r) => ({
        startUtc: r.startTime,
        endUtc: r.endTime,
      })),
      bufferMin: this.config.getOrThrow<number>('booking.bufferMinutesDefault'),
      minLeadMin: this.config.getOrThrow<number>('booking.minLeadTimeMinutes'),
      horizonDays: this.config.getOrThrow<number>(
        'booking.maxBookingHorizonDays',
      ),
      nowUtc,
    };
  }
}
