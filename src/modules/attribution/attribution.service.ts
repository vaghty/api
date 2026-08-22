import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { randomBytes } from 'node:crypto';
import { ProviderKnownClientRepository } from './repositories/provider-known-client.repository';
import { ProviderDeeplinkRepository } from './repositories/provider-deeplink.repository';
import { BookingAttributionRepository } from './repositories/booking-attribution.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { ClientRepository } from '../clients/repositories/client.repository';
import { ProviderDeeplink } from './entities/provider-deeplink.entity';
import { ProviderKnownClient } from './entities/provider-known-client.entity';
import { AttributionSource } from '../../common/enums';
import {
  CommissionReason,
  decideCommission,
} from '../pricing/commission.calculator';
import { normalizeIranPhone } from '../../common/utils/phone.util';

export interface AttributionInput {
  readonly providerId: string;
  readonly clientId: string;
  readonly servicePriceRial: number;
  readonly commissionRateBp: number;
  /** Raw token from the booking request, if the client arrived via a deeplink. */
  readonly deeplinkToken?: string | null;
  /** Explicit source when the caller knows it (e.g. a provider booking by hand). */
  readonly declaredSource?: AttributionSource;
  /** The booking's own creation time — never `now` at settlement. */
  readonly at: Date;
}

export interface AttributionDecision {
  readonly source: AttributionSource;
  readonly deeplinkId: string | null;
  readonly commissionApplies: boolean;
  readonly commissionRial: number;
  readonly reason: CommissionReason;
}

/**
 * Decides who brought a client, and therefore whether the provider owes
 * commission on their first booking.
 *
 * The decision is made ONCE, at hold time, and frozen onto the reservation.
 * Re-deriving it later would produce different answers as the client's
 * history grows and as the provider edits their roster — and the number the
 * provider was quoted at booking is the number they must be charged.
 *
 * Both exemptions are the provider's to claim deliberately: share a deeplink,
 * or register the number in advance. Absent either, the client found them
 * through Vaghty.
 */
@Injectable()
export class AttributionService {
  private readonly logger = new Logger(AttributionService.name);

  constructor(
    private readonly knownClients: ProviderKnownClientRepository,
    private readonly deeplinks: ProviderDeeplinkRepository,
    private readonly attributions: BookingAttributionRepository,
    private readonly reservations: ReservationRepository,
    private readonly clients: ClientRepository,
  ) {}

  /**
   * Resolve attribution and the commission decision for a booking about to be
   * created. Pure decision-making — it writes nothing; `record` persists it
   * inside the caller's transaction once the reservation exists.
   */
  async decide(input: AttributionInput): Promise<AttributionDecision> {
    const deeplink = input.deeplinkToken
      ? await this.deeplinks.findActiveByToken(input.deeplinkToken)
      : null;

    // An unknown or revoked token is not an error: the client still gets to
    // book. It simply does not earn the provider an exemption they can no
    // longer prove.
    if (input.deeplinkToken && !deeplink) {
      this.logger.warn(
        `Booking presented an unknown or revoked deeplink token; treating as direct.`,
      );
    }

    // 🔴 The token must belong to the provider being booked.
    //
    // A deeplink token is PUBLIC by design — its whole purpose is to sit in an
    // Instagram bio where anyone can read it. Accepting any valid token as
    // proof for any booking therefore made commission opt-out universal:
    // append `?ref=` with any provider's token and every booking, at every
    // provider, comes out exempt. Nothing in the flow would look wrong, and
    // the loss shows up only as commission revenue that never arrives.
    //
    // Cross-provider use is treated as no token at all rather than as an
    // error: the client is not necessarily the abuser — they may simply have
    // an old link in a tab — and failing their booking over it would punish
    // the wrong person. The provider just does not get an exemption they
    // cannot prove.
    const ownsToken = deeplink?.providerId === input.providerId;
    if (deeplink && !ownsToken) {
      this.logger.warn(
        `Deeplink ${deeplink.id} belongs to provider ${deeplink.providerId} ` +
          `but was presented for a booking with ${input.providerId}; treating as direct.`,
      );
    }
    const ownDeeplink = ownsToken ? deeplink : null;

    const source = ownDeeplink
      ? AttributionSource.DEEPLINK
      : (input.declaredSource ?? AttributionSource.DIRECT);

    // The roster is keyed by phone, so the client's own number is what we
    // match on. Resolved here rather than passed in: the caller should not
    // have to know that roster matching is phone-based.
    //
    // Deliberately NOT re-normalized. A stored client phone is already
    // canonical — the unique index on clients.phone depends on it — and
    // running it back through normalizeIranPhone would turn any stored value
    // the normalizer no longer accepts into a VALIDATION_ERROR on the booking
    // path, failing a booking over a number the client cannot even see.
    // Normalization belongs on the way in, which is where addKnownClients
    // does it.
    const client = await this.clients.findById(input.clientId);

    const [clientIsOnProviderRoster, clientHasPriorCompletedBooking] =
      await Promise.all([
        client
          ? this.knownClients.wasRegisteredBefore(
              input.providerId,
              client.phone,
              input.at,
            )
          : Promise.resolve(false),
        this.reservations.hasPriorCompletedBooking(
          input.clientId,
          input.providerId,
          input.at,
        ),
      ]);

    const decision = decideCommission({
      servicePriceRial: input.servicePriceRial,
      commissionRateBp: input.commissionRateBp,
      attributionSource: source,
      clientIsOnProviderRoster,
      clientHasPriorCompletedBooking,
    });

    return {
      source,
      deeplinkId: ownDeeplink?.id ?? null,
      commissionApplies: decision.applies,
      commissionRial: decision.amountRial,
      reason: decision.reason,
    };
  }

  /** Persist the evidence for a decision, inside the booking's transaction. */
  async record(
    reservationId: string,
    decision: AttributionDecision,
    em: EntityManager,
    firstTouchAt?: Date | null,
  ): Promise<void> {
    await this.attributions.insert(
      {
        reservationId,
        source: decision.source,
        deeplinkId: decision.deeplinkId,
        firstTouchAt: firstTouchAt ?? null,
      },
      em,
    );
  }

  // ── Provider-facing roster management ──────────────────────────────────

  listKnownClients(
    providerId: string,
    page: number,
    limit: number,
  ): Promise<[ProviderKnownClient[], number]> {
    return this.knownClients.listActive(providerId, page, limit);
  }

  /**
   * Register existing clients. Returns how many were genuinely new, because a
   * re-import must not silently look like it refreshed anything — existing
   * entries keep their original registration date on purpose.
   */
  async addKnownClients(
    providerId: string,
    entries: Array<{ phone: string; label?: string | null }>,
  ): Promise<{ requested: number; added: number }> {
    const normalized = entries.map((entry) => ({
      phone: normalizeIranPhone(entry.phone),
      label: entry.label ?? null,
    }));
    // De-duplicate within the request itself; a multi-row INSERT cannot
    // conflict-resolve against its own rows.
    const unique = [...new Map(normalized.map((e) => [e.phone, e])).values()];
    const added = await this.knownClients.addMany(providerId, unique);
    return { requested: entries.length, added };
  }

  revokeKnownClient(providerId: string, id: string): Promise<boolean> {
    return this.knownClients.revoke(providerId, id);
  }

  // ── Provider-facing deeplinks ──────────────────────────────────────────

  listDeeplinks(providerId: string): Promise<ProviderDeeplink[]> {
    return this.deeplinks.listByProvider(providerId);
  }

  createDeeplink(
    providerId: string,
    label?: string | null,
  ): Promise<ProviderDeeplink> {
    // 32 hex chars from a CSPRNG. Not a credential, but it should not be
    // guessable either — a guessed token would waive someone's commission.
    return this.deeplinks.insert({
      providerId,
      token: randomBytes(16).toString('hex'),
      label,
    });
  }

  revokeDeeplink(providerId: string, id: string): Promise<boolean> {
    return this.deeplinks.revoke(providerId, id);
  }

  /** Public resolution: records the click and reports whose link it is. */
  async resolveDeeplink(token: string): Promise<{ providerId: string } | null> {
    const link = await this.deeplinks.findActiveByToken(token);
    if (!link) {
      return null;
    }
    await this.deeplinks.recordClick(link.id);
    return { providerId: link.providerId };
  }
}
