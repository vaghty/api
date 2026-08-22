import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

/**
 * Body for POST /reservations — the hold-creation request (docs/roadmap.md
 * §11.3). Only format/shape is validated here; business rules (provider
 * exists and is approved, services are active and owned by that provider,
 * the slot is actually free) live in ReservationsService, not this DTO.
 */
export class CreateReservationDto {
  @ApiProperty({ example: 'jane-barber' })
  @IsString({ message: i18nValidationMessage('validation.string') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.required') })
  providerUsername: string;

  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: 10,
    example: ['3fa85f64-5717-4562-b3fc-2c963f66afa6'],
    description:
      'One or more service ids to book together; durations/prices are summed.',
  })
  @IsArray({ message: i18nValidationMessage('validation.pattern') })
  @ArrayMinSize(1, { message: i18nValidationMessage('validation.min') })
  @ArrayMaxSize(10, { message: i18nValidationMessage('validation.max') })
  @ArrayUnique({ message: i18nValidationMessage('validation.arrayUnique') })
  @IsUUID('4', {
    each: true,
    message: i18nValidationMessage('validation.pattern'),
  })
  serviceIds: string[];

  @ApiProperty({ example: '2026-07-15T09:30:00.000Z' })
  @IsISO8601({}, { message: i18nValidationMessage('validation.isoDate') })
  startTime: string;

  @ApiPropertyOptional({
    example: 2_500_000,
    description:
      'Deposit the client chooses to pay now, in Rial. Must be between the ' +
      "service's effective deposit floor and its full price. Omit to pay " +
      'exactly the floor — the minimum the provider will accept.',
  })
  @IsOptional()
  @IsInt({ message: i18nValidationMessage('validation.positiveInt') })
  @Min(0, { message: i18nValidationMessage('validation.min') })
  depositRial?: number;

  @ApiPropertyOptional({
    example: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
    description:
      "The provider's own deeplink token, when the client arrived through " +
      'one. Bookings that carry a valid token never attract commission.',
  })
  @IsOptional()
  @IsString({ message: i18nValidationMessage('validation.string') })
  @MaxLength(64, { message: i18nValidationMessage('validation.maxLength') })
  deeplinkToken?: string;

  @ApiPropertyOptional({
    example: true,
    description:
      "Pay this booking from the caller's in-app credit instead of the " +
      'gateway. A BOOLEAN, not an amount: the server decides how much credit ' +
      'applies, because letting a client name the figure would put the money ' +
      'arithmetic on both sides of the wire.\n\n' +
      'Currently applies only when the balance covers the whole payable ' +
      'amount (deposit + guarantee fee); the booking is then confirmed ' +
      'immediately with no gateway hop. When the balance is short, the flag ' +
      'is ignored and the booking proceeds as a normal card payment — check ' +
      '`money.walletAppliedRial` in the response to see what actually ' +
      'happened rather than assuming.',
  })
  @IsOptional()
  @IsBoolean({ message: i18nValidationMessage('validation.boolean') })
  useWalletCredit?: boolean;
}
