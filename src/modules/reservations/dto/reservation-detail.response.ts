import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import { Reservation } from '../entities/reservation.entity';
import { ReservationStatus } from '../../../common/enums';
import { canExposeCounterpartyPhone } from '../../../common/utils/reservation-contact.util';
import {
  ProviderReservationMoneyResponse,
  ReservationMoneyResponse,
} from './reservation-money.response';

/** Which serialisation of the money block the caller is entitled to. */
export type ReservationViewerRole = 'client' | 'provider' | 'admin';

export class ReservationLineItemSummary {
  @ApiProperty() serviceId: string;
  @ApiProperty() name: string;
  @ApiProperty() durationMin: number;
  @ApiProperty() priceRial: number;
}

/**
 * Response for GET /reservations/:id. Reachable by either the client or the
 * provider on the row (OwnershipGuard allows both), so both counterpart
 * phone fields are exposed conditionally via the same shared predicate used
 * by the Phase 6/7 list responses — each viewer already knows their own
 * number, so echoing it back is not a leak, and this avoids branching the
 * response shape by caller role.
 */
@ApiExtraModels(ReservationMoneyResponse, ProviderReservationMoneyResponse)
export class ReservationDetailResponse {
  @ApiProperty() id: string;

  @ApiProperty({ enum: ReservationStatus }) status: ReservationStatus;

  @ApiProperty() startTime: Date;

  @ApiProperty() endTime: Date;

  @ApiProperty() totalPriceRial: number;

  @ApiProperty() totalDurationMin: number;

  @ApiProperty() providerId: string;

  @ApiProperty() providerDisplayName: string;

  @ApiProperty() providerUsername: string;

  @ApiProperty({ type: String, nullable: true }) providerAddress: string | null;

  @ApiPropertyOptional({
    description: 'Present only once the reservation is confirmed or later.',
  })
  providerPhone?: string;

  @ApiProperty() clientId: string;

  @ApiProperty({ type: String, nullable: true }) clientName: string | null;

  @ApiPropertyOptional({
    description: 'Present only once the reservation is confirmed or later.',
  })
  clientPhone?: string;

  @ApiProperty({ type: [ReservationLineItemSummary] })
  lineItems: ReservationLineItemSummary[];

  /**
   * The Generation-3 money block. Widens to
   * `ProviderReservationMoneyResponse` (adding commission and settlement) when
   * the caller is the provider or an admin.
   *
   * One class with a role-aware factory rather than two response classes: the
   * `@ApiProperty` set then lives in exactly one place and the two shapes
   * cannot drift apart, which is the failure mode that produced the Gen-2/Gen-3
   * split this field exists to close.
   */
  @ApiProperty({
    oneOf: [
      { $ref: getSchemaPath(ReservationMoneyResponse) },
      { $ref: getSchemaPath(ProviderReservationMoneyResponse) },
    ],
    description:
      'The client sees ReservationMoneyResponse. The provider and admin see ' +
      'ProviderReservationMoneyResponse, which adds commission and settlement.',
  })
  money: ReservationMoneyResponse | ProviderReservationMoneyResponse;

  /**
   * Requires the `provider`, `client`, and `lineItems` relations to already be
   * loaded (i.e. built from findByIdWithDetails).
   *
   * `viewer` defaults to 'client' — the narrower serialisation — so a new call
   * site that forgets to pass it under-shares rather than leaking commission.
   */
  static fromEntity(
    reservation: Reservation,
    viewer: ReservationViewerRole = 'client',
  ): ReservationDetailResponse {
    const response: ReservationDetailResponse = {
      id: reservation.id,
      status: reservation.status,
      startTime: reservation.startTime,
      endTime: reservation.endTime,
      totalPriceRial: reservation.totalPriceRial,
      totalDurationMin: reservation.totalDurationMin,
      providerId: reservation.providerId,
      providerDisplayName: reservation.provider.displayName,
      providerUsername: reservation.provider.username,
      providerAddress: reservation.provider.address,
      clientId: reservation.clientId,
      clientName: reservation.client.name,
      lineItems: (reservation.lineItems ?? []).map((item) => ({
        serviceId: item.serviceId,
        name: item.serviceNameSnapshot,
        durationMin: item.durationMinSnapshot,
        priceRial: item.priceRialSnapshot,
      })),
      money:
        viewer === 'client'
          ? ReservationMoneyResponse.fromEntity(reservation)
          : ProviderReservationMoneyResponse.fromEntity(reservation),
    };
    if (canExposeCounterpartyPhone(reservation.status)) {
      response.providerPhone = reservation.provider.phone;
      response.clientPhone = reservation.client.phone;
    }
    return response;
  }
}
