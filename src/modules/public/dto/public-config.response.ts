import { ApiProperty } from '@nestjs/swagger';

/**
 * Platform capabilities a booking page must know before it renders.
 *
 * Exists so the frontends never hardcode "payments are off" — that state is
 * temporary, and a client build that assumed it would keep refusing paid
 * bookings for as long as it stayed in someone's cache. Reading it from the
 * server means flipping PAYMENTS_ENABLED is the only step needed to go live.
 */
export class PublicConfigResponse {
  @ApiProperty({
    description:
      'When false, only zero-price services can be booked; anything with a ' +
      'total above zero is refused with PAYMENTS_DISABLED.',
  })
  paymentsEnabled: boolean;

  @ApiProperty({
    description:
      'Platform fee per revenue-generating reservation, in Rial. Always ' +
      'shown to the client as its own line, never folded into a service ' +
      'price. Not charged on free bookings.',
  })
  bookingFeeRial: number;
}
