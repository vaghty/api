import { ApiProperty } from '@nestjs/swagger';
import { WorkingHours } from '../entities/working-hours.entity';
import { ScheduleWarning } from './schedule-warning.response';

export class WorkingHoursRangeItem {
  @ApiProperty() id: string;

  @ApiProperty() startTime: string;

  @ApiProperty() endTime: string;
}

/** One weekday of the template, always present even when closed (empty `ranges`). */
export class WorkingHoursDayResponse {
  @ApiProperty({
    minimum: 0,
    maximum: 6,
    description: '0 = Sunday .. 6 = Saturday.',
  })
  dayOfWeek: number;

  @ApiProperty({ type: () => WorkingHoursRangeItem, isArray: true })
  ranges: WorkingHoursRangeItem[];
}

export class PutWorkingHoursResponse {
  @ApiProperty({ type: () => WorkingHoursDayResponse, isArray: true })
  workingHours: WorkingHoursDayResponse[];

  @ApiProperty({ type: () => ScheduleWarning, isArray: true })
  warnings: ScheduleWarning[];
}

/**
 * Always returns exactly 7 entries (dayOfWeek 0..6, in order) regardless of
 * how many rows exist — a day with zero rows renders as `ranges: []`, not as
 * a missing array entry, so the frontend can index straight into a fixed
 * 7-slot weekly grid without a "day missing" branch.
 */
export function groupByDay(rows: WorkingHours[]): WorkingHoursDayResponse[] {
  const byDay: WorkingHoursRangeItem[][] = Array.from({ length: 7 }, () => []);
  for (const row of rows) {
    byDay[row.dayOfWeek].push({
      id: row.id,
      startTime: row.startTime,
      endTime: row.endTime,
    });
  }
  return byDay.map((ranges, dayOfWeek) => ({ dayOfWeek, ranges }));
}
