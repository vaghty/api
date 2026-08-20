import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { ProviderCreditRepository } from './repositories/provider-credit.repository';
import { DomainException } from '../../common/exceptions/domain.exception';
import { CreditEntryReason, CreditKind } from '../../common/enums';

/**
 * Provider credits: SMS sends and visibility impressions, bought in packs or
 * granted by a plan.
 *
 * Two rules the revenue doc is firm about, both enforced here rather than by
 * convention:
 *
 *  - **Overage blocks, never bills.** A salon that runs out of SMS stops
 *    sending; it does not receive a surprise invoice. The guarded debit is
 *    what makes that structural.
 *  - **Every movement is explainable.** Append-only entries, so "where did
 *    my 200 messages go" has an answer.
 */
@Injectable()
export class CreditsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly credits: ProviderCreditRepository,
    private readonly config: ConfigService,
  ) {}

  /** Credits are only metered once the packages feature is switched on. */
  private get metered(): boolean {
    return this.config.get<boolean>('features.smsPackages') === true;
  }

  balance(providerId: string, kind: CreditKind): Promise<number> {
    return this.credits.getBalance(providerId, kind);
  }

  /**
   * Add credits. Idempotent on `idempotencyKey`, so a renewal job that runs
   * twice grants one month, not two.
   */
  async grant(input: {
    providerId: string;
    kind: CreditKind;
    amount: number;
    reason: CreditEntryReason;
    idempotencyKey: string;
    note?: string;
    em?: EntityManager;
  }): Promise<boolean> {
    if (input.amount <= 0) {
      return false;
    }
    const run = async (em: EntityManager): Promise<boolean> => {
      const recorded = await this.credits.insertEntry(
        {
          providerId: input.providerId,
          kind: input.kind,
          deltaCredits: input.amount,
          reason: input.reason,
          idempotencyKey: input.idempotencyKey,
          note: input.note ?? null,
        },
        em,
      );
      if (!recorded) {
        // Already granted under this key. The balance move must not repeat.
        return false;
      }
      await this.credits.credit(input.providerId, input.kind, input.amount, em);
      return true;
    };
    return input.em
      ? run(input.em)
      : this.dataSource.transaction((em) => run(em));
  }

  /**
   * Spend credits, or refuse.
   *
   * While the feature is off this always succeeds without recording
   * anything: metering sends before the platform has sold a single package
   * would block salons from messaging their own clients.
   */
  async consume(input: {
    providerId: string;
    kind: CreditKind;
    amount: number;
    idempotencyKey: string;
    note?: string;
    em?: EntityManager;
  }): Promise<void> {
    if (!this.metered || input.amount <= 0) {
      return;
    }
    const run = async (em: EntityManager): Promise<void> => {
      const recorded = await this.credits.insertEntry(
        {
          providerId: input.providerId,
          kind: input.kind,
          deltaCredits: -input.amount,
          reason: CreditEntryReason.CONSUMPTION,
          idempotencyKey: input.idempotencyKey,
          note: input.note ?? null,
        },
        em,
      );
      if (!recorded) {
        // This exact send was already charged for.
        return;
      }
      const ok = await this.credits.tryDebit(
        input.providerId,
        input.kind,
        input.amount,
        em,
      );
      if (!ok) {
        // Rolls back the entry with the rest of the transaction, so a
        // refused send leaves no trace of a charge that never happened.
        throw new DomainException('INSUFFICIENT_CREDITS');
      }
    };
    return input.em
      ? run(input.em)
      : this.dataSource.transaction((em) => run(em));
  }
}
