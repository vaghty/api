import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, ValidateNested } from 'class-validator';
import { WorkingHoursRangeDto } from './working-hours-range.dto';

/**
 * Body for PUT /providers/me/working-hours — a full bulk replace of the
 * weekly template (see WorkingHoursRepository.replaceAllForProvider). An
 * empty array is valid input: it means "closed every day", which a provider
 * temporarily off (illness, travel) may genuinely want.
 */
export class PutWorkingHoursDto {
  @ApiProperty({ type: () => WorkingHoursRangeDto, isArray: true })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WorkingHoursRangeDto)
  ranges: WorkingHoursRangeDto[];
}
