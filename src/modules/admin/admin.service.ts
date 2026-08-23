import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { SettlementService } from '../reservations/settlement.service';
import { EscrowReleaseProducer } from '../queue/producers/escrow-release.producer';
import { ProviderRepository } from '../providers/repositories/provider.repository';
import { ReservationRepository } from '../reservations/repositories/reservation.repository';
import { DisputeRepository } from '../reservations/repositories/dispute.repository';
import { PaymentRepository } from '../payments/repositories/payment.repository';
import { ClientRepository } from '../clients/repositories/client.repository';
import { ClientCredibilityRepository } from '../credibility/repositories/client-credibility.repository';
import { SettlementRequestRepository } from '../reservations/repositories/settlement-request.repository';
import { LedgerAccountRepository } from '../ledger/repositories/ledger-account.repository';
import { LedgerTransactionRepository } from '../ledger/repositories/ledger-transaction.repository';
import { PublicCacheService } from '../public/public-cache.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminProviderResponse } from './dto/admin-provider.response';
import { AdminReservationResponse } from './dto/admin-reservation.response';
import { AdminDisputeResponse } from './dto/admin-dispute.response';
import { ListAdminProvidersQueryDto } from './dto/list-admin-providers.query';
import { ListAdminDisputesQueryDto } from './dto/list-admin-disputes.query';
import { ListAdminReservationsQueryDto } from './dto/list-admin-reservations.query';
import { ListAdminPaymentsQueryDto } from './dto/list-admin-payments.query';
import { ListAdminClientsQueryDto } from './dto/list-admin-clients.query';
import { ListAdminSettlementRequestsQueryDto } from './dto/list-admin-settlement-requests.query';
import {
  ListLedgerAccountsQueryDto,
  ListLedgerTransactionsQueryDto,
} from './dto/list-admin-ledger.query';
import { OverrideCredibilityDto } from './dto/override-credibility.dto';
import {
  AdminClientResponse,
  AdminCredibilityResponse,
} from './dto/admin-client.response';
import {
  LedgerAccountResponse,
  LedgerTransactionResponse,
} from './dto/ledger.response';
import { SettlementRequestResponse } from '../reservations/dto/settlement-request.response';
import { ResolveDisputeDto } from './dto/resolve-dispute.dto';
import { AdminPaymentResponse } from './dto/admin-payment.response';
import { toIranPhoneSearchPrefix } from '../../common/utils/phone.util';
import { RefundRequestRepository } from '../payments/repositories/refund-request.repository';
import { Paginated } from '../../common/dto/paginated.response';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  AuthSubjectType,
  DisputeResolution,
  DisputeStatus,
  NotificationTemplate,
  ProviderStatus,
} from '../../common/enums';

/**
 * Provider approval/suspension and dispute resolution — the two mutating
 * surfaces of the admin panel (docs/roadmap.md §15) — plus the three
 * read-only oversight lists. KPI aggregation lives in the sibling
 * metrics.service.ts, kept separate per the roadmap's own §D file tree.
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly providerRepository: ProviderRepository,
    private readonly reservationRepository: ReservationRepository,
    private readonly disputeRepository: DisputeRepository,
    private readonly paymentRepository: PaymentRepository,
    private readonly refundRequestRepository: RefundRequestRepository,
    private readonly publicCacheService: PublicCacheService,
    private readonly notificationsService: NotificationsService,
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
    private readonly settlement: SettlementService,
    private readonly escrowReleaseProducer: EscrowReleaseProducer,
    private readonly clientRepository: ClientRepository,
    private readonly credibilityRepository: ClientCredibilityRepository,
    private readonly settlementRequestRepository: SettlementRequestRepository,
    private readonly ledgerAccounts: LedgerAccountRepository,
    private readonly ledgerTransactions: LedgerTransactionRepository,
  ) {}

  private readonly logger = new Logger(AdminService.name);

  // ── D4-T11: the fills ────────────────────────────────────────────────
  //
  // Five gaps in the operator surface, each of which had a working backend
  // and no way to look at it. They are grouped here rather than scattered
  // because they share one property worth stating once: every one of them is
  // READ-ONLY except the credibility override, and that one exception is the
  // only place in the admin API where an operator changes a number the system
  // computed for itself. See OverrideCredibilityDto for why it exists and why
  // it is deliberately not permanent.

  /**
   * GET /admin/providers/:id — one provider, in full.
   *
   * The list endpoint answers "who needs a decision"; this answers "what am I
   * about to decide about". Photos are loaded because a provider's portfolio
   * is most of what an approval decision is actually made on.
   */
  async getProvider(id: string): Promise<AdminProviderResponse> {
    const provider = await this.providerRepository.findByIdWithProfile(id);
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }
    return AdminProviderResponse.fromEntity(provider);
  }

  /** GET /admin/clients — the client directory. */
  async listClients(
    query: ListAdminClientsQueryDto,
  ): Promise<Paginated<AdminClientResponse>> {
    const [rows, total] = await this.clientRepository.listPaged({
      q: query.q,
      page: query.page,
      limit: query.limit,
    });
    return Paginated.of(rows.map(AdminClientResponse.fromEntity), total, query);
  }

  /**
   * GET /admin/clients/:id/credibility.
   *
   * 404s for a client id that does not exist, but NOT for a client with no
   * credibility row — that is a client with no history, and it renders as a
   * clean NEW record. Distinguishing the two matters: "this person does not
   * exist" and "this person has done nothing wrong" are opposite answers to
   * the operator's actual question.
   */
  async getCredibility(clientId: string): Promise<AdminCredibilityResponse> {
    const client = await this.clientRepository.findById(clientId);
    if (!client) {
      throw new DomainException('NOT_FOUND');
    }
    const record = await this.credibilityRepository.findByClient(clientId);
    return AdminCredibilityResponse.fromEntity(clientId, record);
  }

  /**
   * PATCH /admin/clients/:id/credibility — the manual override.
   *
   * Logged with the operator's id and their stated reason BEFORE the write,
   * so an override that then fails still leaves evidence that someone
   * attempted it. The record is the point: this is the one endpoint that
   * overrules the anti-no-show system, and an unattributable one would be
   * indistinguishable from a bug the next time somebody audits why a
   * repeat no-show is booking at a zero floor.
   */
  async overrideCredibility(
    clientId: string,
    adminId: string,
    dto: OverrideCredibilityDto,
  ): Promise<AdminCredibilityResponse> {
    const client = await this.clientRepository.findById(clientId);
    if (!client) {
      throw new DomainException('NOT_FOUND');
    }

    const current = await this.credibilityRepository.findByClient(clientId);
    this.logger.warn(
      `Credibility override by admin ${adminId} on client ${clientId}: ` +
        `${current?.tier ?? 'none'} -> ${dto.tier}, ` +
        `floor ${current?.effectiveMinDepositBp ?? 0} -> ` +
        `${dto.effectiveMinDepositBp ?? current?.effectiveMinDepositBp ?? 0}. ` +
        `Reason: ${dto.reason}`,
    );

    await this.credibilityRepository.upsert(clientId, {
      tier: dto.tier,
      // The counts are NOT touched. They are the evidence; the tier is the
      // judgement. Editing the counts to force a tier would corrupt the
      // history that every future recalculation reads, and would make the
      // override permanent by accident — which is exactly what it must not be.
      noShowCount: current?.noShowCount ?? 0,
      lateCancelCount: current?.lateCancelCount ?? 0,
      completedCount: current?.completedCount ?? 0,
      effectiveMinDepositBp:
        dto.effectiveMinDepositBp ?? current?.effectiveMinDepositBp ?? 0,
    });

    return this.getCredibility(clientId);
  }

  /** GET /admin/settlement-requests — oversight of provider-raised pay links. */
  async listSettlementRequests(
    query: ListAdminSettlementRequestsQueryDto,
  ): Promise<Paginated<SettlementRequestResponse>> {
    const [rows, total] = await this.settlementRequestRepository.listPaged({
      status: query.status,
      page: query.page,
      limit: query.limit,
    });
    return Paginated.of(
      rows.map(SettlementRequestResponse.fromEntity),
      total,
      query,
    );
  }

  /** GET /admin/ledger/accounts. */
  async listLedgerAccounts(
    query: ListLedgerAccountsQueryDto,
  ): Promise<Paginated<LedgerAccountResponse>> {
    const [rows, total] = await this.ledgerAccounts.listPagedForAdmin({
      kind: query.kind,
      ownerType: query.ownerType,
      ownerId: query.ownerId,
      page: query.page,
      limit: query.limit,
    });
    return Paginated.of(
      rows.map(LedgerAccountResponse.fromEntity),
      total,
      query,
    );
  }

  /** GET /admin/ledger/transactions. */
  async listLedgerTransactions(
    query: ListLedgerTransactionsQueryDto,
  ): Promise<Paginated<LedgerTransactionResponse>> {
    const [rows, total] = await this.ledgerTransactions.listPagedForAdmin({
      kind: query.kind,
      reservationId: query.reservationId,
      page: query.page,
      limit: query.limit,
    });
    return Paginated.of(
      rows.map(LedgerTransactionResponse.fromEntity),
      total,
      query,
    );
  }

  /**
   * GET /admin/providers — the review queue. Absence of `status` means
   * pending, not "every status": an admin landing on this endpoint with no
   * filter should see exactly what needs a decision.
   */
  async listProviders(
    query: ListAdminProvidersQueryDto,
  ): Promise<Paginated<AdminProviderResponse>> {
    const status = query.status ?? ProviderStatus.PENDING;
    const [rows, total] = await this.providerRepository.findPagedByStatus(
      status,
      query.page,
      query.limit,
    );
    return Paginated.of(
      rows.map((r) => AdminProviderResponse.fromEntity(r)),
      total,
      query,
    );
  }

  /**
   * PATCH /admin/providers/:id/approve. Single non-transactional status
   * update — there is no multi-row invariant to protect here (unlike
   * reservation confirm, which must atomically flip payment + reservation
   * together). Sequencing (DB write -> cache invalidate -> SMS) mirrors
   * PayoutsService.markPaid's own established precedent: the DB write is
   * durable before notify() runs, and notify() is not wrapped in try/catch
   * — if the SMS enqueue throws, the caller sees a 500 even though the
   * approval already committed. A retried PATCH correctly 409s via the
   * state check below rather than double-approving or double-SMS'ing.
   */
  async approveProvider(id: string): Promise<AdminProviderResponse> {
    const provider = await this.providerRepository.findByIdWithProfile(id);
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }
    if (provider.status !== ProviderStatus.PENDING) {
      throw new DomainException('INVALID_STATE_TRANSITION');
    }

    await this.providerRepository.updateStatus(id, ProviderStatus.APPROVED);
    // Reuse the already-loaded row (with photos) rather than a third query —
    // only `status` changes as a result of this call.
    provider.status = ProviderStatus.APPROVED;

    this.publicCacheService.invalidate(provider.username);

    // The booking site, not this API. `profileUrl` goes into the approval SMS
    // as "your page is live at …", and built from `uploads.publicBaseUrl` it
    // pointed at the API host — so the first thing a newly approved provider
    // was told to open 404'd.
    const appOrigin = this.config.getOrThrow<string>('frontend.appOrigin');
    await this.notificationsService.notify({
      recipientType: AuthSubjectType.PROVIDER,
      recipientId: provider.id,
      template: NotificationTemplate.PROVIDER_APPROVED,
      params: { profileUrl: `${appOrigin}/${provider.username}` },
    });

    return AdminProviderResponse.fromEntity(provider);
  }

  /**
   * PATCH /admin/providers/:id/suspend. Deliberately touches ONLY the
   * provider row — no reservation is cancelled, no payment is touched. An
   * existing CONFIRMED booking must keep standing: suspension is about
   * stopping NEW exposure/bookings, never about silently stranding a client
   * who already paid (docs/roadmap.md §15). Two effects follow
   * automatically from status alone, with zero code here: the public page
   * 404s (PublicService only ever matches status='approved' via
   * findApprovedByUsername, and the cache invalidation below makes that
   * immediate rather than waiting out the 60s TTL), and new hold creation
   * 404s (the reservation hold path resolves the provider through the same
   * approved-only lookup — §11.3 step 1). No SMS: unlike approve, suspend
   * has no v1 customer-facing notification.
   */
  async suspendProvider(id: string): Promise<AdminProviderResponse> {
    const provider = await this.providerRepository.findByIdWithProfile(id);
    if (!provider) {
      throw new DomainException('PROVIDER_NOT_FOUND');
    }
    if (provider.status !== ProviderStatus.APPROVED) {
      throw new DomainException('INVALID_STATE_TRANSITION');
    }

    await this.providerRepository.updateStatus(id, ProviderStatus.SUSPENDED);
    provider.status = ProviderStatus.SUSPENDED;
    this.publicCacheService.invalidate(provider.username);

    return AdminProviderResponse.fromEntity(provider);
  }

  /** GET /admin/disputes. An absent `status` means the open queue. */
  async listDisputes(
    query: ListAdminDisputesQueryDto,
  ): Promise<Paginated<AdminDisputeResponse>> {
    const [rows, total] = await this.disputeRepository.listPaged(
      query.page,
      query.limit,
      query.status,
    );
    return Paginated.of(
      rows.map((d) => AdminDisputeResponse.fromEntity(d)),
      total,
      query,
    );
  }

  /**
   * PATCH /admin/disputes/:id/resolve. The guard against double-resolving
   * (DISPUTE_ALREADY_RESOLVED) exists because DisputeRepository.resolve()
   * itself has no such check — a second resolve() call would silently
   * overwrite resolution/resolvedByAdminId/resolvedAt, and the payout
   * aggregation's payability decision depends on `resolution` staying
   * stable once set (docs/roadmap.md §15's "Money semantics" paragraph).
   * Does NOT touch reservation.status — the reservation stays
   * no_show_client either way; only its payout eligibility changes, via
   * ReservationRepository.findPayableInPeriod's own dispute-aware WHERE
   * clause (unchanged, already correct).
   */
  async resolveDispute(
    id: string,
    dto: ResolveDisputeDto,
    adminId: string,
  ): Promise<AdminDisputeResponse> {
    const dispute = await this.disputeRepository.findById(id);
    if (!dispute) {
      throw new DomainException('NOT_FOUND');
    }
    if (dispute.status === DisputeStatus.RESOLVED) {
      throw new DomainException('DISPUTE_ALREADY_RESOLVED');
    }

    await this.disputeRepository.resolve(id, dto.resolution, adminId, dto.note);

    // Resolving a dispute is the moment the money finally moves. Until now
    // the escrow release has been held open by the dispute itself
    // (EscrowReleaseProcessor refuses to release while one is open), so
    // whichever way it goes, this is what unblocks it.
    if (dto.resolution === DisputeResolution.OVERTURNED) {
      // The client was right: refund everything, guarantee fee included.
      await this.dataSource.transaction(async (em) => {
        const reservation = await this.reservationRepository.lockById(
          dispute.reservationId,
          em,
        );
        if (reservation) {
          await this.settlement.settle(
            reservation,
            'dispute_overturned',
            new Date(),
            em,
          );
        }
      });
    } else {
      // The provider was right: release the escrow to them now rather than
      // waiting out a window that has already elapsed.
      await this.escrowReleaseProducer.schedule(dispute.reservationId, 0);
    }
    // Re-fetch with the full relation shape for the response — resolve()
    // itself only returns the bare row. The dispute we just resolved is
    // guaranteed to still exist (disputes are RESTRICT-deleted, never
    // removed), but findByIdWithContext's return type is nullable, so this
    // is checked rather than asserted.
    const resolved = await this.disputeRepository.findByIdWithContext(id);
    if (!resolved) {
      throw new DomainException('NOT_FOUND');
    }
    return AdminDisputeResponse.fromEntity(resolved);
  }

  /** GET /admin/reservations — read-only oversight list. */
  async listReservations(
    query: ListAdminReservationsQueryDto,
  ): Promise<Paginated<AdminReservationResponse>> {
    const [rows, total] = await this.reservationRepository.listForAdminPaged({
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      status: query.status,
      providerId: query.providerId,
      page: query.page,
      limit: query.limit,
    });
    return Paginated.of(
      rows.map((r) => AdminReservationResponse.fromEntity(r)),
      total,
      query,
    );
  }

  /** GET /admin/payments — read-only oversight list. */
  async listPayments(
    query: ListAdminPaymentsQueryDto,
  ): Promise<Paginated<AdminPaymentResponse>> {
    const [rows, total] = await this.paymentRepository.listForAdminPaged({
      status: query.status,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      q: query.q,
      // Normalised HERE rather than in the repository: the repository's job
      // is the SQL, and "what an Iranian operator means by 0998" is a domain
      // fact that belongs beside the other domain facts.
      phonePrefix: query.q
        ? (toIranPhoneSearchPrefix(query.q) ?? undefined)
        : undefined,
      page: query.page,
      limit: query.limit,
    });
    // One GROUP BY over the page's payment ids, not a sum per row. The page
    // is up to 100 and this is the query that would otherwise be the N+1.
    const refunded = await this.refundRequestRepository.sumRefundedForPayments(
      rows.map((p) => p.id),
    );
    return Paginated.of(
      // `?? 0` here rather than inside the repository: a payment with no
      // refunds produces no GROUP BY row, and defaulting at the call site
      // keeps "absent" and "zero" distinguishable in the layer below.
      rows.map((p) =>
        AdminPaymentResponse.fromEntity(p, refunded.get(p.id) ?? 0),
      ),
      total,
      query,
    );
  }
}
