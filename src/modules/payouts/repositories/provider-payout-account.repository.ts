import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { ProviderPayoutAccount } from '../entities/provider-payout-account.entity';

/** The ONLY class allowed to touch TypeORM for the provider_payout_accounts table. */
@Injectable()
export class ProviderPayoutAccountRepository {
  constructor(
    @InjectRepository(ProviderPayoutAccount)
    private readonly repo: Repository<ProviderPayoutAccount>,
  ) {}

  private scoped(em?: EntityManager): Repository<ProviderPayoutAccount> {
    return em ? em.getRepository(ProviderPayoutAccount) : this.repo;
  }

  findByProvider(
    providerId: string,
    em?: EntityManager,
  ): Promise<ProviderPayoutAccount | null> {
    return this.scoped(em).findOne({ where: { providerId } });
  }

  /**
   * Set or replace a provider's destination account.
   *
   * Always clears `verifiedAt`. A changed IBAN is an unverified IBAN —
   * carrying the old verification across would make the whole check
   * bypassable by editing the number after it passed.
   */
  async upsert(
    providerId: string,
    data: { iban: string; nationalCode?: string | null },
  ): Promise<ProviderPayoutAccount> {
    const existing = await this.findByProvider(providerId);
    const account = this.repo.create({
      ...(existing ?? {}),
      providerId,
      iban: data.iban,
      nationalCode: data.nationalCode ?? null,
      verifiedAt: null,
      verificationError: null,
      ownerName: null,
      bankName: null,
    });
    return this.repo.save(account);
  }

  async markVerified(
    id: string,
    data: { ownerName: string; bankName: string },
  ): Promise<void> {
    await this.repo.update(
      { id },
      { ...data, verifiedAt: new Date(), verificationError: null },
    );
  }

  async markUnverified(id: string, reason: string): Promise<void> {
    await this.repo.update(
      { id },
      { verifiedAt: null, verificationError: reason.slice(0, 255) },
    );
  }
}
