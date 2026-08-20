import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  RefundPort,
  RefundRequestInput,
  RefundSnapshot,
  RefundState,
  RefundSubmitResult,
} from '../../../../common/interfaces/refund.port';
import { VandarHttpClient } from '../vandar-http.client';
import { fromTomanResponse, toRefundAmountToman } from '../../currency.util';

interface RawRefund {
  id?: string;
  amount?: number;
  wage?: number;
  status?: string;
  receipt_url?: string | null;
}

interface RefundResponse {
  data?: { results?: RawRefund[]; result?: RawRefund };
}

/**
 * Vandar Refund — returning money to the card it came from.
 *
 * Deliberately NOT the ordinary refund path. A client who cancels gets wallet
 * credit, which is an internal ledger movement and touches no gateway at all.
 * This adapter exists for the admin escape hatch: a dispute or goodwill case
 * where the money genuinely has to leave the platform.
 *
 * Two constraints worth knowing before calling it: the refund only works
 * against a transaction that actually succeeded, and it draws on the Vandar
 * wallet balance — refunding more than the wallet holds fails with
 * `not_enough_resource`, which is a treasury problem rather than a bug.
 */
@Injectable()
export class VandarRefundAdapter implements RefundPort {
  private readonly logger = new Logger(VandarRefundAdapter.name);

  constructor(
    private readonly http: VandarHttpClient,
    private readonly config: ConfigService,
  ) {}

  private enabled(): boolean {
    return this.config.getOrThrow<boolean>('payment.vandar.refundEnabled');
  }

  async submit(input: RefundRequestInput): Promise<RefundSubmitResult> {
    if (!this.enabled()) {
      return {
        status: 'rejected',
        transient: false,
        code: 'capability_not_provisioned',
        reason: 'Vandar refund is not enabled for this account',
      };
    }

    const result = await this.http.bearer<RefundResponse>(
      'POST',
      this.http.businessPath(
        `/v3/business/:business/transaction/${input.gatewayTransactionId}/refund`,
      ),
      {
        // Omitting the amount asks Vandar for a full refund of the original.
        ...(input.amountRial !== undefined
          ? { amount: toRefundAmountToman(input.amountRial) }
          : {}),
        ...(input.description ? { description: input.description } : {}),
        ...(input.notifyUrl ? { notify_url: input.notifyUrl } : {}),
      },
    );

    if (!result.ok) {
      this.logger.warn(
        `Vandar refund rejected for transaction=${input.gatewayTransactionId}: ${result.code} ${result.message}`,
      );
      return {
        status: 'rejected',
        transient: result.transient,
        code: result.code,
        reason: result.message,
      };
    }

    const raw = result.data.data?.results?.[0] ?? result.data.data?.result;
    if (!raw?.id) {
      return {
        status: 'rejected',
        transient: false,
        code: 'vandar_malformed_response',
        reason: 'refund accepted but no refund object was returned',
      };
    }

    this.logger.log(
      `Vandar refund accepted id=${raw.id} transaction=${input.gatewayTransactionId}`,
    );
    return { status: 'accepted', snapshot: toSnapshot(raw) };
  }

  async inquire(gatewayRefundId: string): Promise<RefundSnapshot | null> {
    if (!this.enabled()) {
      return null;
    }
    const result = await this.http.bearer<RefundResponse>(
      'GET',
      this.http.businessPath(
        `/v3/business/:business/refund/${gatewayRefundId}`,
      ),
    );
    if (!result.ok) {
      return null;
    }
    const raw = result.data.data?.result ?? result.data.data?.results?.[0];
    return raw ? toSnapshot(raw) : null;
  }
}

function toSnapshot(raw: RawRefund): RefundSnapshot {
  return {
    gatewayRefundId: String(raw.id),
    state: toState(raw.status),
    // Refund figures come back in Toman, like everything on api.vandar.io.
    amountRial: raw.amount !== undefined ? fromTomanResponse(raw.amount) : 0,
    wageRial: raw.wage !== undefined ? fromTomanResponse(raw.wage) : 0,
    receiptUrl: raw.receipt_url ?? null,
  };
}

function toState(status: string | undefined): RefundState {
  switch (status) {
    case 'DONE':
    case 'SUCCEED':
      return 'done';
    case 'FAILED':
    case 'CANCELED':
      return 'failed';
    default:
      // Unknown means still in flight; never assume a refund completed.
      return 'pending';
  }
}
