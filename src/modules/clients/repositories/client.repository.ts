import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { Client } from '../entities/client.entity';
import { Language } from '../../../common/enums';

/**
 * The ONLY class allowed to touch TypeORM for the clients table. Services
 * depend on these intent-named methods, never on Repository<Client> directly
 * — this keeps query details swappable and keeps services trivially
 * unit-testable with a plain object mock.
 *
 * Transaction rule: mutating methods accept an optional trailing
 * EntityManager so a service can compose several repositories inside one
 * dataSource.transaction(async (em) => ...). Repositories never BEGIN/COMMIT
 * themselves — orchestration is a service concern.
 */
@Injectable()
export class ClientRepository {
  constructor(
    @InjectRepository(Client) private readonly repo: Repository<Client>,
  ) {}

  /** Use the transaction's manager when one is passed, the default repo otherwise. */
  private scoped(em?: EntityManager): Repository<Client> {
    return em ? em.getRepository(Client) : this.repo;
  }

  findById(id: string): Promise<Client | null> {
    return this.repo.findOne({ where: { id } });
  }

  /** phone must already be E.164-normalized (common/utils/phone.util.ts) — enforced by callers. */
  findByPhone(phone: string): Promise<Client | null> {
    return this.repo.findOne({ where: { phone } });
  }

  /** First-OTP-verification signup path: creates the row with the verified timestamp in one write. */
  createVerified(
    phone: string,
    preferredLang: Language,
    em?: EntityManager,
  ): Promise<Client> {
    const client = this.scoped(em).create({
      phone,
      preferredLang,
      phoneVerifiedAt: new Date(),
    });
    return this.scoped(em).save(client);
  }

  async updateProfile(
    id: string,
    patch: Partial<Pick<Client, 'name' | 'preferredLang'>>,
  ): Promise<Client> {
    await this.repo.update({ id }, patch);
    return this.repo.findOneOrFail({ where: { id } });
  }
}
