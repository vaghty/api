import { Injectable } from '@nestjs/common';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { ClientCredibilityRepository } from '../credibility/repositories/client-credibility.repository';
import { ProviderKnownClientRepository } from '../attribution/repositories/provider-known-client.repository';
import { ListProviderClientsQueryDto } from './dto/list-provider-clients.query';
import {
  ProviderClientDetailResponse,
  ProviderClientResponse,
} from './dto/provider-client.response';
import { ProviderReservationResponse } from './dto/provider-reservation.response';
import { Paginated } from '../../common/dto/paginated.response';
import { DomainException } from '../../common/exceptions/domain.exception';
import { CredibilityTier } from '../../common/enums';

/** How much history B5's detail panel carries. */
export const CLIENT_HISTORY_LIMIT = 20;

/**
 * The provider's CRM — B4 (list) and B5 (detail).
 *
 * ── WHAT "THE PROVIDER'S CLIENTS" MEANS ───────────────────────────────────
 *
 * It is a relationship, not an entity. There is no row anywhere that says
 * "this client belongs to this provider"; there are reservations, and a
 * client is on a provider's list exactly when at least one non-hold booking
 * connects them. Everything here follows from that, including the security
 * property that matters most: `getClient` returns 404 for any client this
 * provider has never served, so the endpoint cannot be walked to enumerate
 * the platform's clients by guessing UUIDs. That is a consequence of the
 * aggregate returning null, not a separate check that could be forgotten.
 *
 * ── WHY CREDIBILITY IS SHOWN, CAREFULLY ───────────────────────────────────
 *
 * The tier is platform-wide. A provider seeing it learns something true
 * about a client's behaviour elsewhere, which is why it is limited to the
 * tier and the resulting deposit floor — never the underlying counts from
 * other providers' bookings. The provider needs to understand why this
 * client's deposit is higher; they do not need another business's incident
 * history.
 */
@Injectable()
export class CrmService {
  constructor(
    private readonly reservations: ReservationRepository,
    private readonly credibility: ClientCredibilityRepository,
    private readonly knownClients: ProviderKnownClientRepository,
  ) {}

  /** B4. */
  async listClients(
    providerId: string,
    query: ListProviderClientsQueryDto,
  ): Promise<Paginated<ProviderClientResponse>> {
    const [rows, total] = await this.reservations.listProviderClientsPaged(
      providerId,
      {
        page: query.page,
        limit: query.limit,
        q: query.q,
        sort: query.sort,
      },
    );
    return Paginated.of(rows.map(ProviderClientResponse.fromRow), total, query);
  }

  /** B5. */
  async getClient(
    providerId: string,
    clientId: string,
  ): Promise<ProviderClientDetailResponse> {
    const aggregate = await this.reservations.getProviderClientAggregate(
      providerId,
      clientId,
    );
    // A client this provider has never served is NOT_FOUND rather than an
    // empty detail: an empty page for any id would turn this route into a
    // "does this client exist on Vaghty" oracle for anyone with a provider
    // account.
    if (!aggregate) {
      throw new DomainException('NOT_FOUND');
    }

    const [record, history, onRoster] = await Promise.all([
      this.credibility.findByClient(clientId),
      this.reservations.listProviderClientHistory(
        providerId,
        clientId,
        CLIENT_HISTORY_LIMIT,
      ),
      // `new Date()` and not the booking time, deliberately: this asks
      // whether the client is on the roster NOW, for display. The
      // anti-backdating rule that uses the booking's own creation time lives
      // in the attribution path, where it decides money.
      this.knownClients.wasRegisteredBefore(
        providerId,
        aggregate.phone,
        new Date(),
      ),
    ]);

    return {
      ...ProviderClientResponse.fromRow(aggregate),
      // A client with no credibility row has simply never triggered a
      // recalculation — they are NEW, not broken.
      credibilityTier: record?.tier ?? CredibilityTier.NEW,
      credibilityMinDepositBp: record?.effectiveMinDepositBp ?? 0,
      onKnownClientRoster: onRoster,
      history: history.map((row) =>
        ProviderReservationResponse.fromEntity(row),
      ),
    };
  }
}
