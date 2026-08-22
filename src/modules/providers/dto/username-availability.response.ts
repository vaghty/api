import { ApiProperty } from '@nestjs/swagger';

/**
 * Why a username cannot be claimed. Distinct values rather than one boolean,
 * because the three cases need three different things from the provider:
 *
 * - `format`   — fix the characters (the field can say what is allowed)
 * - `reserved` — pick a different name entirely; no variation of this one
 *                will ever work
 * - `taken`    — someone else has it; a variation probably WILL work
 *
 * Collapsing `reserved` into `taken` is the tempting simplification and it is
 * a bad one: a provider told "taken" for a reserved word sits there trying
 * `admin1`, `admin2`, `admin_`, none of which are the problem.
 */
export type UsernameUnavailableReason = 'format' | 'reserved' | 'taken';

/**
 * Response for GET /providers/me/username/available (B10).
 *
 * Echoes `username` back so a UI that has raced two keystrokes can discard a
 * reply that no longer matches its field, without threading a request id.
 */
export class UsernameAvailabilityResponse {
  @ApiProperty({ description: 'Echo of the queried username.' })
  username: string;

  @ApiProperty()
  available: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['format', 'reserved', 'taken'],
    description: 'Null when available.',
  })
  reason: UsernameUnavailableReason | null;
}
