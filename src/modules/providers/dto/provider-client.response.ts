import { ApiProperty } from '@nestjs/swagger';
import { ProviderClientRow } from '../../reservations/repositories/reservation.repository';
import { CredibilityTier } from '../../../common/enums';
import { ProviderReservationResponse } from './provider-reservation.response';

/**
 * One row of the provider's CRM list (B4).
 *
 * ── THE PHONE NUMBER IS HERE ON PURPOSE ───────────────────────────────────
 *
 * Everywhere else in this API, contact exchange is gated: the public profile
 * never carries a phone, and `ProviderReservationResponse` reveals the
 * client's only once the booking is real. This response carries it
 * unconditionally, and that is not an oversight — every client on this list
 * has, by construction, completed or at least confirmed a booking with this
 * provider. The gate exists to protect strangers from each other; these are
 * not strangers, and the list is useless for its actual purpose (calling
 * someone who did not turn up) without it.
 */
export class ProviderClientResponse {
  @ApiProperty() clientId: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null is common and normal — a client identity is a phone.',
  })
  name: string | null;

  @ApiProperty() phone: string;

  @ApiProperty({ description: 'Bookings that were not abandoned holds.' })
  visits: number;

  @ApiProperty() completed: number;

  @ApiProperty({ description: 'Times this client did not turn up.' })
  noShows: number;

  @ApiProperty() cancellations: number;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  firstVisitAt: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  lastVisitAt: string | null;

  @ApiProperty({
    description:
      'Gross price of this client’s completed bookings with THIS ' +
      'provider, in Rial. Not what the provider kept after commission, and ' +
      'not this client’s spend across the platform.',
  })
  lifetimeValueRial: number;

  static fromRow(row: ProviderClientRow): ProviderClientResponse {
    return {
      clientId: row.clientId,
      name: row.name,
      phone: row.phone,
      visits: row.visits,
      completed: row.completed,
      noShows: row.noShows,
      cancellations: row.cancellations,
      firstVisitAt: row.firstVisitAt?.toISOString() ?? null,
      lastVisitAt: row.lastVisitAt?.toISOString() ?? null,
      lifetimeValueRial: row.lifetimeValueRial,
    };
  }
}

/**
 * B5 — one client, as this provider sees them.
 *
 * Extends the list row rather than redefining it, so a field can never mean
 * one thing in the list and another in the detail panel opened from it.
 */
export class ProviderClientDetailResponse extends ProviderClientResponse {
  @ApiProperty({
    enum: CredibilityTier,
    description:
      'The client’s PLATFORM-WIDE credibility tier — computed from their ' +
      'behaviour everywhere, not only with this provider. Shown because it ' +
      'explains why this client’s deposit floor may be higher than ' +
      'another’s, which providers otherwise read as a pricing bug.',
  })
  credibilityTier: CredibilityTier;

  @ApiProperty({
    description:
      'The personal deposit floor this client carries, in basis points. Zero ' +
      'means no personal minimum; the service and platform floors still apply.',
  })
  credibilityMinDepositBp: number;

  @ApiProperty({
    description:
      'Whether this client’s phone is on the provider’s known-client ' +
      'roster — the roster that makes a booking commission-free because the ' +
      'provider brought them, not Vaghty.',
  })
  onKnownClientRoster: boolean;

  @ApiProperty({
    type: () => ProviderReservationResponse,
    isArray: true,
    description:
      'Recent bookings with this provider, newest first. Bounded, not ' +
      'paginated — the full record is the reservations list.',
  })
  history: ProviderReservationResponse[];
}
