import { ApiProperty } from '@nestjs/swagger';

/** Response for POST /reservations/:id/confirm — where to send the client to pay. */
export class ConfirmReservationResponse {
  @ApiProperty() redirectUrl: string;
}
