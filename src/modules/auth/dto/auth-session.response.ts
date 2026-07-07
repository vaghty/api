import { ApiProperty } from '@nestjs/swagger';
import { AuthSubjectType } from '../../../common/enums';

/**
 * The token pair returned by POST /auth/refresh (and the base of the verify
 * response). The access token is a short-lived (15 min) signed JWT; the refresh
 * token is an opaque 30-day secret whose hash — never the raw value — is stored
 * server-side. The raw refresh token is shown exactly once, here.
 */
export class AuthTokensResponse {
  @ApiProperty({
    description: 'Short-lived signed JWT for the Authorization header.',
  })
  accessToken: string;

  @ApiProperty({
    description:
      'Opaque refresh token; present in the response body only once.',
  })
  refreshToken: string;
}

/**
 * The response to POST /auth/otp/verify: the fresh token pair plus two hints
 * the frontend routes on. `profileComplete` is always true for clients/admins
 * and, for providers, true only once they have at least one service and one
 * working-hours row — the frontend sends a provider into onboarding while it's
 * false. `role` echoes who just authenticated so the client can pick its shell.
 */
export class VerifyOtpResponse extends AuthTokensResponse {
  @ApiProperty({
    description:
      'False while a provider still needs onboarding; always true otherwise.',
  })
  profileComplete: boolean;

  @ApiProperty({ enum: AuthSubjectType })
  role: AuthSubjectType;
}
