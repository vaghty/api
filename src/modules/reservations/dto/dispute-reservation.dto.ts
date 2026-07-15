import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/** Body for POST /reservations/:id/dispute — the client's stated reason for disputing a no-show mark. */
export class DisputeReservationDto {
  @ApiProperty({
    minLength: 10,
    maxLength: 1000,
    example:
      'The provider was actually present and available at the booked time — I was there at 9:30 and no one showed up.',
  })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MinLength(10, { message: i18nValidationMessage('validation.minLength') })
  @MaxLength(1000, { message: i18nValidationMessage('validation.maxLength') })
  reason: string;
}
