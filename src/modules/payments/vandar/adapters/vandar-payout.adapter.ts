import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BankHealth,
  GatewayBalance,
  IbanVerification,
  PayoutPort,
  PayoutRequest,
  PayoutSnapshot,
  PayoutState,
  PayoutSubmitResult,
} from '../../../../common/interfaces/payout.port';
import { VandarHttpClient } from '../vandar-http.client';
import {
  fromTomanResponse,
  toSettlementAmountToman,
} from '../../currency.util';

/**
 * Vandar's purpose code for the transfer. 19 = خرید خدمات (purchase of
 * services), which is what a payout to a salon actually is. Getting this
 * wrong is not cosmetic — banks use it for reporting.
 */
const REASON_CODE_SERVICE_PURCHASE = '19';

interface RawSettlement {
  id?: string;
  amount?: number;
  amount_toman?: number;
  wage_toman?: number;
  status?: string;
  receipt_url?: string | null;
}

interface StoreResponse {
  data?: { settlement?: RawSettlement[] };
}

interface InquiryResponse {
  data?: { settlement?: RawSettlement | RawSettlement[] };
}

interface IbanInquiryResponse {
  data?: {
    account_owners?: Array<{ firstName?: string; lastName?: string }>;
    bank_name?: string;
  };
}

interface MatchResponse {
  data?: { result?: string };
}

interface BanksResponse {
  data?: Array<{ name?: string; code?: string; a2a?: { is_active?: boolean } }>;
}

/**
 * Vandar Settlement — moving a provider's earnings to their IBAN.
 *
 * The single most important detail: **the request amount is in TOMAN** while
 * IPG's is in Rial (docs/vandar.md §2). Both go through named converters so
 * the unit is never a judgement call at the call site.
 *
 * `trackId` is our own payout id. Vandar treats it as an idempotency key and
 * will only ever process one settlement per key, which is what makes a
 * retried payout job safe: a duplicate submit returns the original rather
 * than moving money twice.
 */
interface BalanceResponse {
  readonly wallet?: number | string;
  readonly data?: {
    readonly wallet?: number | string;
    readonly available_balance?: number | string;
  };
}

@Injectable()
export class VandarPayoutAdapter implements PayoutPort {
  private readonly logger = new Logger(VandarPayoutAdapter.name);

  constructor(
    private readonly http: VandarHttpClient,
    private readonly config: ConfigService,
  ) {}

  private enabled(): boolean {
    return this.config.getOrThrow<boolean>('payment.vandar.settlementEnabled');
  }

  /** No cast here on purpose — the compiler should police this shape. */
  private notProvisioned(): PayoutSubmitResult {
    return {
      status: 'rejected',
      transient: false,
      code: 'capability_not_provisioned',
      reason: 'Vandar settlement is not enabled for this account',
    };
  }

  async submit(request: PayoutRequest): Promise<PayoutSubmitResult> {
    if (!this.enabled()) {
      return this.notProvisioned();
    }

    const amountToman = toSettlementAmountToman(request.amountRial);
    const result = await this.http.bearer<StoreResponse>(
      'POST',
      this.http.businessPath('/v3/business/:business/settlement/store'),
      {
        amount: amountToman,
        iban: request.iban,
        track_id: request.trackId,
        reason_code: REASON_CODE_SERVICE_PURCHASE,
        ...(request.description
          ? { description: request.description.slice(0, 256) }
          : {}),
        ...(request.instant ? { is_instant: true } : {}),
        ...(request.notifyUrl ? { notify_url: request.notifyUrl } : {}),
        ...(request.receiverNationalCode
          ? {
              receiver_information: {
                national_code: request.receiverNationalCode,
              },
            }
          : {}),
      },
    );

    if (!result.ok) {
      this.logger.warn(
        `Vandar settlement rejected for track_id=${request.trackId}: ${result.code} ${result.message}`,
      );
      return {
        status: 'rejected',
        transient: result.transient,
        code: result.code,
        reason: result.message,
      };
    }

    const raw = result.data.data?.settlement?.[0];
    if (!raw) {
      return {
        status: 'rejected',
        transient: false,
        code: 'vandar_malformed_response',
        reason: 'settlement accepted but no settlement object was returned',
      };
    }

    this.logger.log(
      `Vandar settlement accepted track_id=${request.trackId} amountToman=${amountToman} instant=${Boolean(request.instant)}`,
    );
    return { status: 'accepted', snapshot: toSnapshot(request.trackId, raw) };
  }

  async inquire(trackId: string): Promise<PayoutSnapshot | null> {
    if (!this.enabled()) {
      return null;
    }
    const result = await this.http.bearer<InquiryResponse>(
      'GET',
      this.http.businessPath(`/v4/business/:business/settlement/${trackId}`),
    );
    if (!result.ok) {
      return null;
    }
    const payload = result.data.data?.settlement;
    const raw = Array.isArray(payload) ? payload[0] : payload;
    return raw ? toSnapshot(trackId, raw) : null;
  }

  async cancel(trackId: string): Promise<boolean> {
    if (!this.enabled()) {
      return false;
    }
    const result = await this.http.bearer(
      'DELETE',
      this.http.businessPath(`/v4/business/:business/settlement/${trackId}`),
      { cancel_mode: 'PENDING' },
    );
    return result.ok;
  }

  /**
   * Two inquiries, deliberately in sequence rather than in parallel: if the
   * IBAN itself is bad there is no point paying for the name match too.
   *
   * Both endpoints answer HTTP 200 even when the answer is "no" — a mismatch
   * and an insufficient inquiry balance both come back 200 — so the body is
   * what decides, never the status code (docs/vandar.md §7).
   */
  async verifyIban(input: {
    iban: string;
    nationalCode?: string | null;
  }): Promise<IbanVerification> {
    if (!this.enabled()) {
      return {
        status: 'unavailable',
        reason: 'Vandar settlement is not enabled for this account',
      };
    }

    const inquiry = await this.http.bearer<IbanInquiryResponse>(
      'POST',
      this.http.businessPath('/v3/business/:business/customers/inquiry/iban'),
      { iban: input.iban },
    );
    if (!inquiry.ok) {
      // A transient failure must not read as "this IBAN is bad" — the
      // provider would be told their perfectly good account was rejected.
      return inquiry.transient
        ? { status: 'unavailable', reason: inquiry.message }
        : { status: 'rejected', reason: inquiry.message };
    }

    const owner = inquiry.data.data?.account_owners?.[0];
    const ownerName = [owner?.firstName, owner?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (!ownerName) {
      return {
        status: 'rejected',
        reason: 'the bank returned no account holder',
      };
    }

    if (input.nationalCode) {
      const match = await this.http.bearer<MatchResponse>(
        'POST',
        this.http.businessPath(
          '/v3/business/:business/customers/inquiry/match-national-code-iban',
        ),
        { national_code: input.nationalCode, iban: input.iban },
      );
      if (!match.ok) {
        return match.transient
          ? { status: 'unavailable', reason: match.message }
          : { status: 'rejected', reason: match.message };
      }
      if (match.data.data?.result !== 'MATCH') {
        return {
          status: 'rejected',
          reason: 'the national code does not match the account holder',
        };
      }
    }

    return {
      status: 'verified',
      ownerName,
      bankName: inquiry.data.data?.bank_name ?? 'unknown',
    };
  }

  /**
   * The business wallet's real balance. Vandar answers in **Toman** here
   * (docs/vandar.md §2), so it goes through the named converter like every
   * other amount crossing this boundary — a raw read would be a silent 10x
   * error in the one number the reconciler exists to check.
   */
  async balance(): Promise<GatewayBalance | null> {
    if (!this.enabled()) {
      return null;
    }
    const result = await this.http.bearer<BalanceResponse>(
      'GET',
      this.http.businessPath('/v2/business/:business/balance'),
    );
    if (!result.ok) {
      return null;
    }
    const wallet = result.data.data?.wallet ?? result.data.wallet;
    if (wallet === undefined || wallet === null) {
      return null;
    }
    const available = result.data.data?.available_balance ?? wallet;
    return {
      totalRial: fromTomanResponse(Number(wallet)),
      availableRial: fromTomanResponse(Number(available)),
    };
  }

  async bankHealth(): Promise<BankHealth[]> {
    if (!this.enabled()) {
      return [];
    }
    const result = await this.http.bearer<BanksResponse>(
      'GET',
      this.http.businessPath('/v3/business/:business/settlement/banks'),
    );
    if (!result.ok) {
      return [];
    }
    return (result.data.data ?? []).map((bank) => ({
      name: bank.name ?? 'unknown',
      code: bank.code ?? '',
      active: bank.a2a?.is_active !== false,
    }));
  }
}

/**
 * Vandar reports the amount twice — `amount` in Rial and `amount_toman` in
 * Toman. We read the Toman field and convert, so there is exactly one unit
 * assumption in play rather than two that could silently disagree.
 */
function toSnapshot(trackId: string, raw: RawSettlement): PayoutSnapshot {
  return {
    trackId,
    gatewayId: raw.id ?? null,
    state: toState(raw.status),
    amountRial:
      raw.amount_toman !== undefined
        ? fromTomanResponse(raw.amount_toman)
        : (raw.amount ?? 0),
    wageRial:
      raw.wage_toman !== undefined ? fromTomanResponse(raw.wage_toman) : 0,
    receiptUrl: raw.receipt_url ?? null,
  };
}

function toState(status: string | undefined): PayoutState {
  switch (status) {
    case 'DONE':
      return 'done';
    case 'CANCELED':
      return 'canceled';
    case 'RETURNED':
      return 'returned';
    default:
      // Anything unrecognised is treated as still in flight. Guessing "done"
      // on an unknown status would release a payout that never landed.
      return 'pending';
  }
}
