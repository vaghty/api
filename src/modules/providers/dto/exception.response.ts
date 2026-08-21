import { ApiProperty } from '@nestjs/swagger';
import { Exception as AvailabilityException } from '../entities/exception.entity';
import { ExceptionType } from '../../../common/enums';
import { ScheduleWarning } from './schedule-warning.response';

export class ExceptionResponse {
  @ApiProperty() id: string;

  @ApiProperty() date: string;

  @ApiProperty({ type: String, nullable: true }) startTime: string | null;

  @ApiProperty({ type: String, nullable: true }) endTime: string | null;

  @ApiProperty({ enum: ExceptionType }) type: ExceptionType;

  @ApiProperty({ type: String, nullable: true }) note: string | null;

  static fromEntity(exception: AvailabilityException): ExceptionResponse {
    return {
      id: exception.id,
      date: exception.date,
      startTime: exception.startTime,
      endTime: exception.endTime,
      type: exception.type,
      note: exception.note,
    };
  }
}

export class CreateExceptionResponse {
  @ApiProperty({ type: () => ExceptionResponse }) exception: ExceptionResponse;

  @ApiProperty({ type: () => ScheduleWarning, isArray: true })
  warnings: ScheduleWarning[];
}
