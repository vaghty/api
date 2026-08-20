import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  PAYOUT_GATEWAY,
  PayoutPort,
} from '../../common/interfaces/payout.port';
import { ProviderPayoutAccountRepository } from './repositories/provider-payout-account.repository';
import { ProviderPayoutAccount } from './entities/provider-payout-account.entity';
import { DomainException } from '../../common/exceptions/domain.exception';

/** IR followed by 24 digits. */
const IBAN_PATTERN = /^IR\d{24}$/;

/**
 * Registering and verifying where a provider gets paid.
 *
 * Verification is done once and cached, because each attempt costs two billed
 * gateway inquiries. It is re-run only when the IBAN itself changes — and
 * changing it clears the previous verification, so the check cannot be
 * bypassed by passing once and then editing the number.
 */
@Injectable()
export class PayoutAccountService {
  private readonly logger = new Logger(PayoutAccountService.name);

  constructor(
    private readonly accounts: ProviderPayoutAccountRepository,
    @Optional()
    @Inject(PAYOUT_GATEWAY)
    private readonly gateway: PayoutPort | null,
  ) {}

  get(providerId: string): Promise<ProviderPayoutAccount | null> {
    return this.accounts.findByProvider(providerId);
  }

  /**
   * Register or replace the destination account, then verify it immediately.
   *
   * A failed verification is not an error the caller has to handle: the
   * account is saved either way, unverified, with the reason attached, so the
   * provider can see what the bank said and correct it.
   */
  async register(
    providerId: string,
    input: { iban: string; nationalCode?: string | null },
  ): Promise<ProviderPayoutAccount> {
    const iban = input.iban.replace(/\s+/g, '').toUpperCase();
    if (!IBAN_PATTERN.test(iban)) {
      throw new DomainException('VALIDATION_ERROR');
    }

    await this.accounts.upsert(providerId, {
      iban,
      nationalCode: input.nationalCode ?? null,
    });
    return this.verify(providerId);
  }

  /** Re-run verification against the stored IBAN. */
  async verify(providerId: string): Promise<ProviderPayoutAccount> {
    const account = await this.accounts.findByProvider(providerId);
    if (!account) {
      throw new DomainException('PAYOUT_ACCOUNT_MISSING');
    }
    if (!this.gateway) {
      await this.accounts.markUnverified(
        account.id,
        'the payment gateway cannot verify bank accounts',
      );
      return this.requireAccount(providerId);
    }

    const result = await this.gateway.verifyIban({
      iban: account.iban,
      nationalCode: account.nationalCode,
    });

    if (result.status === 'verified') {
      await this.accounts.markVerified(account.id, {
        ownerName: result.ownerName,
        bankName: result.bankName,
      });
      this.logger.log(`Payout account verified for provider ${providerId}.`);
    } else {
      // 'unavailable' is recorded exactly like 'rejected' in effect — no
      // payout may go out — but the message distinguishes "we could not
      // check" from "the bank said no", which is what the provider needs to
      // know to act.
      await this.accounts.markUnverified(account.id, result.reason);
      this.logger.warn(
        `Payout account not verified for provider ${providerId}: ${result.reason}`,
      );
    }
    return this.requireAccount(providerId);
  }

  private async requireAccount(
    providerId: string,
  ): Promise<ProviderPayoutAccount> {
    const account = await this.accounts.findByProvider(providerId);
    if (!account) {
      throw new DomainException('PAYOUT_ACCOUNT_MISSING');
    }
    return account;
  }
}
