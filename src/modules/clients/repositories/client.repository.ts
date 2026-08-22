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

  /**
   * The admin's client directory (D4-T11), newest first.
   *
   * `q` matches name and phone with one ILIKE each, the same grammar the
   * provider CRM uses — an operator and a provider looking someone up type
   * the same thing, and two search behaviours for one concept is two bug
   * reports.
   *
   * No credibility, no reservation counts, no wallet balance. Those are
   * per-client aggregates and joining four of them onto a paged directory is
   * the N+1 that AdminProviderResponse's own comment already talks the
   * codebase out of once. The detail routes serve them.
   */
  listPaged(opts: {
    q?: string;
    page: number;
    limit: number;
  }): Promise<[Client[], number]> {
    const qb = this.repo.createQueryBuilder('c');
    if (opts.q) {
      qb.where('(c.name ILIKE :pattern OR c.phone ILIKE :pattern)', {
        pattern: `%${opts.q.trim()}%`,
      });
    }
    return qb
      .orderBy('c.created_at', 'DESC')
      .addOrderBy('c.id', 'ASC')
      .skip((opts.page - 1) * opts.limit)
      .take(opts.limit)
      .getManyAndCount();
  }

  /**
   * The walk-in path (B9): a provider records an appointment for someone who
   * has no Vaghty account.
   *
   * `phoneVerifiedAt` stays NULL and that is the entire point of this method
   * existing beside `createVerified`. We have not verified this number — a
   * provider typed it. Writing a verification timestamp we did not earn would
   * put a row in the database that claims a check happened when none did, and
   * every later question that asks "is this number confirmed to reach this
   * person" would get the wrong answer. The client verifies it themselves the
   * first time they log in with an OTP, at which point the auth path sets it.
   *
   * `name` is accepted here because the provider knows it and there is
   * nowhere else it would come from — an unverified client has no profile of
   * their own to fill in yet.
   */
  createUnverified(
    phone: string,
    name: string | null,
    preferredLang: Language,
    em?: EntityManager,
  ): Promise<Client> {
    const client = this.scoped(em).create({
      phone,
      name,
      preferredLang,
      phoneVerifiedAt: null,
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
