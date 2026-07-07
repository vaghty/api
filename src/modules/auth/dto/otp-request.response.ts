import { ApiProperty } from '@nestjs/swagger';

/**
 * Response for POST /auth/otp/request. Intentionally carries no signal about
 * whether the phone maps to an existing account (or, for role=admin, whether
 * it's a real admin) — the shape is identical in every case so the endpoint
 * can't be used to enumerate registered users. `expiresInSeconds` just tells
 * the frontend how long to run its resend countdown.
 */
export class OtpRequestResponse {
  @ApiProperty({ example: 120, description: 'Seconds until the code expires.' })
  expiresInSeconds: number;
}
