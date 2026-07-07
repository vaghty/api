import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DateTime } from 'luxon';
import { WorkingHoursRepository } from './repositories/working-hours.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { PutWorkingHoursDto } from './dto/put-working-hours.dto';
import { WorkingHoursRangeDto } from './dto/working-hours-range.dto';
import {
  PutWorkingHoursResponse,
  WorkingHoursDayResponse,
  groupByDay,
} from './dto/working-hours.response';
import { ScheduleWarning } from './dto/schedule-warning.response';
import {
  TEHRAN_ZONE,
  localRangeToUtcInterval,
} from './utils/tehran-schedule.util';
import { ReservationStatus } from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';
import { Reservation } from '../reservations/entities/reservation.entity';

/**
 * The weekly working-hours template: a full bulk replace per PUT, exactly as
 * WorkingHoursRepository.replaceAllForProvider requires (delete-all +
 * insert-all inside one transaction it does not open itself — see that
 * method's own header for why `em` is non-optional there).
 */
@Injectable()
export class WorkingHoursService {
  constructor(
    private readonly workingHoursRepository: WorkingHoursRepository,
    private readonly reservationRepository: ReservationRepository,
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
  ) {}

  async get(providerId: string): Promise<WorkingHoursDayResponse[]> {
    const rows = await this.workingHoursRepository.listByProvider(providerId);
    return groupByDay(rows);
  }

  async put(
    providerId: string,
    dto: PutWorkingHoursDto,
  ): Promise<PutWorkingHoursResponse> {
    this.validateRanges(dto.ranges);

    const saved = await this.dataSource.transaction((em) =>
      this.workingHoursRepository.replaceAllForProvider(
        providerId,
        dto.ranges,
        em,
      ),
    );

    // Non-blocking: real providers change their hours; existing paid
    // bookings stand regardless (docs/roadmap.md Phase 7.4). Computed after
    // the commit since it's advisory only, not part of the atomic replace.
    const warnings = await this.computeWarnings(providerId, dto.ranges);

    return { workingHours: groupByDay(saved), warnings };
  }

  /**
   * Clean, translated errors before ever touching the DB. The
   * `no_overlapping_working_hours` exclusion constraint remains the backstop
   * for anything a bug here might miss — this check exists so a legitimate
   * mistake gets a helpful 422 instead of a rolled-back transaction.
   */
  private validateRanges(ranges: WorkingHoursRangeDto[]): void {
    for (const range of ranges) {
      if (range.startTime >= range.endTime) {
        throw new DomainException('VALIDATION_ERROR');
      }
    }

    const byDay = new Map<number, WorkingHoursRangeDto[]>();
    for (const range of ranges) {
      const group = byDay.get(range.dayOfWeek) ?? [];
      group.push(range);
      byDay.set(range.dayOfWeek, group);
    }

    for (const group of byDay.values()) {
      const sorted = [...group].sort((a, b) =>
        a.startTime.localeCompare(b.startTime),
      );
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].startTime < sorted[i - 1].endTime) {
          throw new DomainException('WORKING_HOURS_OVERLAP');
        }
      }
    }
  }

  /**
   * Narrow, self-contained check — NOT the Phase 8 availability calculator.
   * It only asks "does this specific already-confirmed reservation still fit
   * inside the NEW template on its own weekday", by converting the new
   * template's matching-weekday ranges into UTC instants for that
   * reservation's own calendar date and testing containment.
   */
  private async computeWarnings(
    providerId: string,
    newRanges: WorkingHoursRangeDto[],
  ): Promise<ScheduleWarning[]> {
    const now = new Date();
    const horizonDays = this.config.getOrThrow<number>(
      'booking.maxBookingHorizonDays',
    );
    const horizonEnd = DateTime.fromJSDate(now)
      .plus({ days: horizonDays })
      .toJSDate();

    const candidates = await this.reservationRepository.findManyOverlapping(
      providerId,
      now,
      horizonEnd,
      [ReservationStatus.CONFIRMED],
    );

    const warnings: ScheduleWarning[] = [];
    for (const reservation of candidates) {
      if (!this.fitsNewTemplate(reservation, newRanges)) {
        warnings.push({
          reservationId: reservation.id,
          startTime: reservation.startTime,
        });
      }
    }
    return warnings;
  }

  private fitsNewTemplate(
    reservation: Reservation,
    newRanges: WorkingHoursRangeDto[],
  ): boolean {
    const startLocal = DateTime.fromJSDate(reservation.startTime).setZone(
      TEHRAN_ZONE,
    );
    // luxon: Monday=1..Sunday=7 -> the app's own 0=Sunday..6=Saturday.
    const dayOfWeek = startLocal.weekday % 7;
    const dateIso = startLocal.toISODate();
    if (!dateIso) {
      return false;
    }

    return newRanges
      .filter((range) => range.dayOfWeek === dayOfWeek)
      .some((range) => {
        const { start, end } = localRangeToUtcInterval(
          dateIso,
          range.startTime,
          range.endTime,
        );
        return reservation.startTime >= start && reservation.endTime <= end;
      });
  }
}
