import { Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { ExceptionRepository } from './repositories/exception.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { CreateExceptionDto } from './dto/create-exception.dto';
import {
  ExceptionResponse,
  CreateExceptionResponse,
} from './dto/exception.response';
import { ScheduleWarning } from './dto/schedule-warning.response';
import {
  TEHRAN_ZONE,
  localRangeToUtcInterval,
} from './utils/tehran-schedule.util';
import { ExceptionType, ReservationStatus } from '../../common/enums';
import { DomainException } from '../../common/exceptions/domain.exception';
import { Reservation } from '../reservations/entities/reservation.entity';

/**
 * One-off schedule overrides (day off / custom block) for a specific
 * calendar date, layered on top of the weekly working-hours template. See
 * the Exception entity's own header for why it's named `Exception` rather
 * than something availability-specific.
 */
@Injectable()
export class ExceptionsService {
  constructor(
    private readonly exceptionRepository: ExceptionRepository,
    private readonly reservationRepository: ReservationRepository,
  ) {}

  async list(providerId: string): Promise<ExceptionResponse[]> {
    const today = this.todayTehranIso();
    const rows = await this.exceptionRepository.listUpcoming(providerId, today);
    return rows.map((row) => ExceptionResponse.fromEntity(row));
  }

  async create(
    providerId: string,
    dto: CreateExceptionDto,
  ): Promise<CreateExceptionResponse> {
    if (dto.date < this.todayTehranIso()) {
      throw new DomainException('EXCEPTION_IN_PAST');
    }
    this.validateTimeConsistency(dto);

    const exception = await this.exceptionRepository.insert({
      providerId,
      date: dto.date,
      type: dto.type,
      startTime: dto.startTime ?? null,
      endTime: dto.endTime ?? null,
      note: dto.note ?? null,
    });

    const warnings = await this.computeWarnings(providerId, dto);

    return { exception: ExceptionResponse.fromEntity(exception), warnings };
  }

  async remove(providerId: string, exceptionId: string): Promise<void> {
    const exception = await this.exceptionRepository.findOwned(
      exceptionId,
      providerId,
    );
    if (!exception) {
      throw new DomainException('NOT_FOUND');
    }
    await this.exceptionRepository.remove(exceptionId);
  }

  /**
   * `day_off` blocks the whole day, so times must be absent; `custom_block`
   * blocks a specific window, so both times are required and must be
   * ordered. Cross-field, so it lives here rather than in the DTO's
   * per-property decorators.
   */
  private validateTimeConsistency(dto: CreateExceptionDto): void {
    if (dto.type === ExceptionType.DAY_OFF) {
      if (dto.startTime !== undefined || dto.endTime !== undefined) {
        throw new DomainException('VALIDATION_ERROR');
      }
      return;
    }
    if (!dto.startTime || !dto.endTime || dto.startTime >= dto.endTime) {
      throw new DomainException('VALIDATION_ERROR');
    }
  }

  /**
   * Non-blocking (docs/roadmap.md Phase 7.5): flags already-confirmed
   * reservations on this date that the new override now conflicts with,
   * without preventing the save or touching the bookings themselves.
   */
  private async computeWarnings(
    providerId: string,
    dto: CreateExceptionDto,
  ): Promise<ScheduleWarning[]> {
    const dayStartLocal = DateTime.fromISO(dto.date, {
      zone: TEHRAN_ZONE,
    }).startOf('day');
    const dayStartUtc = dayStartLocal.toUTC().toJSDate();
    const dayEndUtc = dayStartLocal.plus({ days: 1 }).toUTC().toJSDate();

    const candidates = await this.reservationRepository.findManyOverlapping(
      providerId,
      dayStartUtc,
      dayEndUtc,
      [ReservationStatus.CONFIRMED],
    );

    if (dto.type === ExceptionType.DAY_OFF) {
      return candidates.map((r) => this.toWarning(r));
    }

    const { startTime, endTime } = dto;
    if (!startTime || !endTime) {
      // Unreachable in practice: validateTimeConsistency already guarantees
      // both times exist for a custom_block before create() gets here.
      return [];
    }

    // custom_block: only reservations whose window actually overlaps the block.
    const { start: blockStart, end: blockEnd } = localRangeToUtcInterval(
      dto.date,
      startTime,
      endTime,
    );
    return candidates
      .filter((r) => r.startTime < blockEnd && r.endTime > blockStart)
      .map((r) => this.toWarning(r));
  }

  private toWarning(reservation: Reservation): ScheduleWarning {
    return { reservationId: reservation.id, startTime: reservation.startTime };
  }

  private todayTehranIso(): string {
    const iso = DateTime.now().setZone(TEHRAN_ZONE).toISODate();
    // toISODate() only returns null for an invalid DateTime, which DateTime.now() never is.
    return iso as string;
  }
}
