import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GatewayCaptureInput,
  GatewayCaptureResult,
  GatewayInquiryResult,
  GatewayVerifyResult,
  PaymentGatewayPort,
} from '../../../../common/interfaces/payment-gateway.port';
import { PaymentGateway } from '../../../../common/enums';
import { VandarHttpClient } from '../vandar-http.client';
import { toIpgAmountRial } from '../../currency.util';
import { DomainException } from '../../../../common/exceptions/domain.exception';

/** `code` values on the transaction-inquiry response (docs/vandar.md §4.3). */
const TX_CODE = {
  INVALID: 0,
  AWAITING_CONFIRMATION: 1,
  ALREADY_CONFIRMED: 2,
  EXPIRED: 3,
  FAILED: 4,
} as const;

interface SendResponse {
  status: number;
  token?: string;
}

interface VerifyResponse {
  status: number;
  amount?: string | number;
  realAmount?: number;
  wage?: string | number;
  transId?: number;
  cardNumber?: string;
  message?: string;
}

interface TransactionResponse {
  status: number;
  code?: number;
  amount?: string | number;
  transId?: number;
  refnumber?: string;
  message?: string;
}

/**
 * Vandar IPG — taking the client's deposit and guarantee fee.
 *
 * Two behaviours here exist because of things Vandar's documentation gets
 * wrong, both found by calling the live API (docs/vandar.md §3.1):
 *
 *  - The real minimum is 16,200 Rial, not the documented 1,000. It is
 *    rejected here with a translatable error rather than being sent and
 *    bounced, so the client sees a sentence instead of a Persian gateway
 *    string.
 *  - `callback_url` must be on a registered domain, which means localhost can
 *    never reach this adapter successfully. That is a deployment fact, not a
 *    bug, and it is why the mock gateway remains the local default.
 */
@Injectable()
export class VandarGatewayAdapter implements PaymentGatewayPort {
  readonly gateway = PaymentGateway.VANDAR;

  private readonly logger = new Logger(VandarGatewayAdapter.name);

  constructor(
    private readonly http: VandarHttpClient,
    private readonly config: ConfigService,
  ) {}

  private minimumAmountRial(): number {
    return this.config.getOrThrow<number>('payment.vandar.ipgMinAmountRial');
  }

  async capture(input: GatewayCaptureInput): Promise<GatewayCaptureResult> {
    const amount = toIpgAmountRial(input.amountRial);
    if (amount < this.minimumAmountRial()) {
      throw new DomainException('PAYMENT_AMOUNT_BELOW_MINIMUM', {
        minimum: this.minimumAmountRial(),
      });
    }

    const result = await this.http.postIpg<SendResponse>('/api/v4/send', {
      amount,
      callback_url: input.callbackUrl,
      description: input.description.slice(0, 255),
      ...(input.factorNumber ? { factorNumber: input.factorNumber } : {}),
      ...(input.mobileNumber ? { mobile_number: input.mobileNumber } : {}),
    });

    if (!result.ok || !result.data.token) {
      // capture has no failure variant: there is nothing sensible for a
      // caller to do with a half-started checkout, and the reservation must
      // not be left thinking a session exists.
      // PAYMENT_CAPTURE_FAILED, not PAYMENT_VERIFY_FAILED: nothing has been
      // verified because nothing was ever charged. The old code sent anyone
      // debugging this to the callback handler looking for a payment row that
      // does not exist.
      //
      // The overwhelmingly common cause in development is `callback_url` —
      // Vandar only accepts one on a registered domain, and it allow-lists
      // the calling IP, so a localhost API can never open a session. That is
      // a deployment fact rather than a bug, and it is why `.env.example`
      // ships `PAYMENT_PROVIDER=mock`.
      throw new DomainException(
        result.ok === false && result.transient
          ? 'GATEWAY_UNAVAILABLE'
          : 'PAYMENT_CAPTURE_FAILED',
        { reason: result.ok ? 'no token returned' : result.code },
      );
    }

    const token = result.data.token;
    this.logger.log(
      `Vandar capture opened for reservation=${input.reservationId} amountRial=${amount}`,
    );
    return {
      reference: token,
      redirectUrl: `${this.config.getOrThrow<string>('payment.vandar.ipgBaseUrl')}/v4/${token}`,
    };
  }

  /**
   * Confirm the money is really ours.
   *
   * Vandar's verify answers **exactly once per transaction**. A crash between
   * their commit and ours would otherwise turn a paid booking into a failed
   * one on retry, so a non-transient verify failure falls through to the
   * inquiry endpoint, where `code: 2` means "already confirmed" — i.e. we
   * verified it before and simply lost the answer.
   */
  async verify(input: {
    reference: string;
    amountRial: number;
  }): Promise<GatewayVerifyResult> {
    const result = await this.http.postIpg<VerifyResponse>('/api/v4/verify', {
      token: input.reference,
    });

    if (result.ok) {
      const paid = toNumber(result.data.amount) ?? input.amountRial;
      const wage = toNumber(result.data.wage) ?? 0;
      return {
        status: 'verified',
        receiptRef: String(result.data.transId ?? input.reference),
        paidAmountRial: paid,
        gatewayWageRial: wage,
        cardMask: result.data.cardNumber,
      };
    }

    if (result.transient) {
      return { status: 'failed', transient: true, reason: result.message };
    }

    // The once-only answer may already have been consumed. Ask the
    // authoritative endpoint before declaring a paid booking unpaid.
    const inquiry = await this.inquire({ reference: input.reference });
    if (inquiry.status === 'paid') {
      this.logger.log(
        `Vandar verify was already consumed for ${input.reference}; inquiry confirms payment.`,
      );
      return {
        status: 'verified',
        receiptRef: inquiry.receiptRef,
        paidAmountRial: inquiry.paidAmountRial,
        gatewayWageRial: 0,
      };
    }
    if (inquiry.status === 'awaiting_confirmation') {
      return {
        status: 'failed',
        transient: true,
        reason: 'gateway still awaiting confirmation',
      };
    }
    if (inquiry.status === 'unknown') {
      return {
        status: 'failed',
        transient: inquiry.transient,
        reason: inquiry.reason,
      };
    }
    return { status: 'failed', transient: false, reason: result.message };
  }

  async inquire(input: { reference: string }): Promise<GatewayInquiryResult> {
    const result = await this.http.postIpg<TransactionResponse>(
      '/api/v4/transaction',
      { token: input.reference },
    );

    if (!result.ok) {
      return {
        status: 'unknown',
        transient: result.transient,
        reason: result.message,
      };
    }

    const code = result.data.code;
    const paidAmountRial = toNumber(result.data.amount) ?? 0;
    const receiptRef = String(
      result.data.transId ?? result.data.refnumber ?? input.reference,
    );

    switch (code) {
      case TX_CODE.ALREADY_CONFIRMED:
        return { status: 'paid', receiptRef, paidAmountRial };
      case TX_CODE.AWAITING_CONFIRMATION:
        return { status: 'awaiting_confirmation' };
      case TX_CODE.INVALID:
        return { status: 'not_paid', reason: 'invalid transaction' };
      case TX_CODE.EXPIRED:
        return { status: 'not_paid', reason: 'payment window expired' };
      case TX_CODE.FAILED:
        return { status: 'not_paid', reason: 'payment failed at the gateway' };
      default:
        return {
          status: 'unknown',
          transient: false,
          reason: `unrecognised transaction code ${String(code)}`,
        };
    }
  }
}

/** Vandar returns amounts as strings on some fields and numbers on others. */
function toNumber(value: string | number | undefined): number | null {
  if (typeof value === 'number') return Math.round(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.round(parsed) : null;
  }
  return null;
}
