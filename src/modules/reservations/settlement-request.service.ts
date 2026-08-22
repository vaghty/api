import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { SettlementRequestRepository } from './repositories/settlement-request.repository';
import { ReservationRepository } from './repositories/reservation.repository';
import { ClientRepository } from '../clients/repositories/client.repository';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { SettlementRequest } from './entities/settlement-request.entity';
import { DomainException } from '../../common/exceptions/domain.exception';
import { formatRial } from '../../common/utils/money.util';
import {
  AuthSubjectType,
  NotificationTemplate,
  RemainderStatus,
  ReservationStatus,
  SettlementRequestStatus,
} from '../../common/enums';

/** How long a pay link stays live. */
const REQUEST_TTL_HOURS = 24;

/**
 * «درخواست تسویه» — the provider asks, in the app, for the balance the client
 * still owes.
 *
 * The revenue document calls in-person settlement the platform's single
 * biggest blind spot (docs/سند-مدل-درآمدی-Vaghty.md §2.3): cash at the chair
 * means Vaghty never learns real GMV, cannot show a salon what its visibility
 * package actually sold, and has to take the provider's word for the
 * commission base. One tap that texts the client a pay link closes all three.
 *
 * The offline path is kept deliberately. Removing it would add friction and
 * cost bookings; the product answer is to make the online route the easy one
 * and record the offline one honestly — flagged as provider-asserted, because
 * that is exactly what it is.
 */
@Injectable()
export class SettlementRequestService {
  private readonly logger = new Logger(SettlementRequestService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly requests: SettlementRequestRepository,
    private readonly reservations: ReservationRepository,
    private readonly clients: ClientRepository,
    private readonly providers: ProviderRepository,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Raise (or re-surface) a pay link for a booking's remaining balance.
   *
   * Re-requesting returns the existing live request rather than minting a
   * second one: a provider tapping twice because the client did not answer
   * must not leave two payable links against the same balance.
   */
  async request(
    reservationId: string,
    providerId: string,
  ): Promise<SettlementRequest> {
    const reservation = await this.reservations.findById(reservationId);
    if (!reservation || reservation.providerId !== providerId) {
      throw new DomainException('NOT_FOUND');
    }
    this.assertRemainderOutstanding(
      reservation.remainderStatus,
      reservation.remainderRial,
    );
    if (reservation.status !== ReservationStatus.CONFIRMED) {
      throw new DomainException('INVALID_STATE_TRANSITION');
    }

    const existing = await this.requests.findPending(reservationId);
    if (existing && existing.expiresAt.getTime() > Date.now()) {
      return existing;
    }

    const created = await this.requests.insert({
      reservationId,
      requestedByProviderId: providerId,
      amountRial: reservation.remainderRial,
      expiresAt: new Date(Date.now() + REQUEST_TTL_HOURS * 3_600_000),
    });

    const [client, provider] = await Promise.all([
      this.clients.findById(reservation.clientId),
      this.providers.findById(providerId),
    ]);
    if (client && provider) {
      await this.notifications.notify({
        recipientType: AuthSubjectType.CLIENT,
        recipientId: client.id,
        template: NotificationTemplate.SETTLEMENT_REQUESTED,
        params: {
          providerName: provider.displayName,
          amount: formatRial(reservation.remainderRial),
          // TWO corrections in one line. The origin was `uploads.publicBaseUrl`
          // — this API — when a client tapping this SMS needs the booking
          // site. And the path was `/pay/`, which the customers app has never
          // served: the route is `/settle/:id`. A remainder-payment link that
          // 404s means the client phones the salon instead, which is the
          // support contact this whole flow exists to avoid.
          payUrl: `${this.config.getOrThrow<string>('frontend.appOrigin')}/settle/${created.id}`,
        },
      });
    }

    this.logger.log(
      `Settlement requested for reservation ${reservationId}: ${reservation.remainderRial} Rial.`,
    );
    return created;
  }

  /** The live request a client is being asked to pay, if any. */
  async findPayable(id: string): Promise<SettlementRequest> {
    const request = await this.requests.findById(id);
    if (!request) {
      throw new DomainException('NOT_FOUND');
    }
    if (request.status !== SettlementRequestStatus.PENDING) {
      throw new DomainException('REMAINDER_ALREADY_SETTLED');
    }
    if (request.expiresAt.getTime() <= Date.now()) {
      throw new DomainException('SETTLEMENT_REQUEST_EXPIRED');
    }
    return request;
  }

  /**
   * Record that the balance was handed over in person.
   *
   * No money moves through the ledger: none reached the platform. The value
   * is purely that GMV stops being invisible — and it is flagged as
   * provider-asserted, because nothing here was verified.
   */
  async markSettledOffline(
    reservationId: string,
    providerId: string,
  ): Promise<void> {
    await this.dataSource.transaction(async (em) => {
      const reservation = await this.reservations.lockById(reservationId, em);
      if (!reservation || reservation.providerId !== providerId) {
        throw new DomainException('NOT_FOUND');
      }
      this.assertRemainderOutstanding(
        reservation.remainderStatus,
        reservation.remainderRial,
      );

      await this.reservations.setRemainderStatus(
        reservationId,
        RemainderStatus.SETTLED_OFFLINE,
        em,
      );

      // Any live pay link would now be a second charge for money already
      // handed over in cash.
      const pending = await this.requests.findPending(reservationId, em);
      if (pending) {
        await this.requests.cancel(pending.id, em);
      }
    });

    this.logger.log(
      `Reservation ${reservationId} remainder marked settled offline (unverified).`,
    );
  }

  private assertRemainderOutstanding(
    status: RemainderStatus,
    amountRial: number,
  ): void {
    if (amountRial <= 0 || status === RemainderStatus.NOT_DUE) {
      throw new DomainException('REMAINDER_NOT_DUE');
    }
    if (status !== RemainderStatus.PENDING) {
      throw new DomainException('REMAINDER_ALREADY_SETTLED');
    }
  }
}
