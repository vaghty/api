import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  REFUND_GATEWAY,
  RefundPort,
} from '../../common/interfaces/refund.port';
import { RefundRequestRepository } from './repositories/refund-request.repository';
import { PaymentRepository } from './repositories/payment.repository';
import { LedgerService } from '../ledger/ledger.service';
import { RefundRequest } from './entities/refund-request.entity';
import { DomainException } from '../../common/exceptions/domain.exception';
import {
  LedgerAccountKind,
  LedgerOwnerType,
  LedgerTransactionKind,
  PaymentStatus,
  RefundRequestStatus,
} from '../../common/enums';

/**
 * Sending money back to the card it came from.
 *
 * The escape hatch, not the normal path. A cancellation refunds to wallet
 * credit, which costs nothing and keeps the money in the platform; this is
 * for when it genuinely has to leave — a dispute the client won and does not
 * want credit for, or a goodwill call.
 *
 * The refund is funded from the client's WALLET, not from thin air. That is
 * what makes over-refunding structurally impossible: the ledger's guarded
 * debit refuses to take more than the client is actually owed, so a
 * mistyped amount fails loudly instead of quietly gifting money.
 */
@Injectable()
export class RefundService {
  private readonly logger = new Logger(RefundService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly refunds: RefundRequestRepository,
    private readonly payments: PaymentRepository,
    private readonly ledger: LedgerService,
    @Optional()
    @Inject(REFUND_GATEWAY)
    private readonly gateway: RefundPort | null,
  ) {}

  /**
   * Refund a captured payment, in whole or in part, back to the card.
   *
   * Committed to the ledger first, then sent to the gateway. If the gateway
   * call fails the request is marked failed and the ledger movement reversed,
   * rather than leaving a client credited for money that never moved.
   */
  async refund(input: {
    paymentId: string;
    adminId: string;
    amountRial?: number;
    reason?: string;
  }): Promise<RefundRequest> {
    const payment = await this.payments.findByIdWithReservation(
      input.paymentId,
    );
    if (!payment) {
      throw new DomainException('NOT_FOUND');
    }
    if (payment.status !== PaymentStatus.SUCCEEDED) {
      // There is nothing to send back from a payment that never landed.
      throw new DomainException('REFUND_WINDOW_CLOSED');
    }

    const alreadyRefunded = await this.refunds.sumRefundedForPayment(
      payment.id,
    );
    const remaining = payment.amountRial - alreadyRefunded;
    const amountRial = input.amountRial ?? remaining;
    if (amountRial <= 0 || amountRial > remaining) {
      throw new DomainException('REFUND_WINDOW_CLOSED');
    }

    const clientId = payment.reservation.clientId;
    const request = await this.dataSource.transaction(async (em) => {
      const created = await this.refunds.insert(
        {
          paymentId: payment.id,
          clientId,
          amountRial,
          requestedByAdminId: input.adminId,
          reason: input.reason ?? null,
        },
        em,
      );

      // Converts wallet credit into cash leaving the platform. The guarded
      // debit on the client wallet is the over-refund guard: it simply
      // refuses if they are not owed this much.
      await this.ledger.post(
        {
          kind: LedgerTransactionKind.CARD_REFUND,
          idempotencyKey: `refund:${created.id}`,
          paymentId: payment.id,
          reservationId: payment.reservationId,
          description: `card refund authorised by admin ${input.adminId}`,
          legs: [
            {
              kind: LedgerAccountKind.CLIENT_WALLET,
              ownerType: LedgerOwnerType.CLIENT,
              ownerId: clientId,
              amountRial,
            },
            {
              kind: LedgerAccountKind.CASH_VANDAR,
              ownerType: LedgerOwnerType.PLATFORM,
              ownerId: null,
              amountRial: -amountRial,
            },
          ],
        },
        em,
      );
      return created;
    });

    await this.submit(
      request,
      payment.gatewayVerificationRef ?? payment.gatewayReference,
    );
    return this.requireRequest(request.id);
  }

  private async submit(
    request: RefundRequest,
    gatewayTransactionId: string,
  ): Promise<void> {
    if (!this.gateway) {
      await this.markFailedAndReverse(
        request,
        'the bound gateway cannot issue refunds',
      );
      return;
    }

    const result = await this.gateway.submit({
      gatewayTransactionId,
      amountRial: request.amountRial,
      description: request.reason ?? 'Vaghty refund',
    });

    if (result.status === 'rejected') {
      await this.markFailedAndReverse(request, result.reason);
      return;
    }

    await this.refunds.update(request.id, {
      gatewayRefundId: result.snapshot.gatewayRefundId,
      wageRial: result.snapshot.wageRial,
      status:
        result.snapshot.state === 'done'
          ? RefundRequestStatus.SUCCEEDED
          : RefundRequestStatus.PENDING,
    });
  }

  /**
   * Undo the ledger movement when the gateway would not take the refund.
   * Leaving it in place would show the client's credit as spent on a refund
   * that never happened.
   */
  private async markFailedAndReverse(
    request: RefundRequest,
    reason: string,
  ): Promise<void> {
    this.logger.error(
      `Refund ${request.id} rejected: ${reason}. Reversing the ledger movement.`,
    );
    await this.dataSource.transaction(async (em) => {
      await this.refunds.update(
        request.id,
        { status: RefundRequestStatus.FAILED },
        em,
      );
      await this.ledger.post(
        {
          kind: LedgerTransactionKind.CARD_REFUND,
          idempotencyKey: `refund-reversal:${request.id}`,
          paymentId: request.paymentId,
          description: `refund ${request.id} failed at the gateway`,
          legs: [
            {
              kind: LedgerAccountKind.CASH_VANDAR,
              ownerType: LedgerOwnerType.PLATFORM,
              ownerId: null,
              amountRial: request.amountRial,
            },
            {
              kind: LedgerAccountKind.CLIENT_WALLET,
              ownerType: LedgerOwnerType.CLIENT,
              ownerId: request.clientId,
              amountRial: -request.amountRial,
            },
          ],
        },
        em,
      );
    });
  }

  private async requireRequest(id: string): Promise<RefundRequest> {
    const found = await this.refunds.findById(id);
    if (!found) {
      throw new DomainException('NOT_FOUND');
    }
    return found;
  }
}
