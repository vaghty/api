import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export type ReservationOutcome = 'completed' | 'no_show_client';

const ALLOWED_OUTCOMES: ReservationOutcome[] = ['completed', 'no_show_client'];

/** Body for PATCH /reservations/:id/outcome — the provider's recorded visit result. */
export class RecordOutcomeDto {
  @ApiProperty({ enum: ALLOWED_OUTCOMES })
  @IsIn(ALLOWED_OUTCOMES, { message: i18nValidationMessage('validation.enum') })
  outcome: ReservationOutcome;
}
