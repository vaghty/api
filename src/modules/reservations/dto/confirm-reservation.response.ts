import { ApiProperty } from '@nestjs/swagger';

/** Response for POST /reservations/:id/confirm — where to send the client to pay. */
export class ConfirmReservationResponse {
  @ApiProperty({
    example:
      'https://sandbox.zarinpal.com/pg/StartPay/A00000000000000000000000000123456789',
  })
  redirectUrl: string;
}
