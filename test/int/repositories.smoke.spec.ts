import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { entities } from '../../src/database/entities';
import { orderedMigrations } from '../../src/database/migrations';
import { Client } from '../../src/modules/clients/entities/client.entity';
import { Provider } from '../../src/modules/providers/entities/provider.entity';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import { ClientRepository } from '../../src/modules/clients/repositories/client.repository';
import { ProviderRepository } from '../../src/modules/providers/repositories/provider.repository';
import { ReservationRepository } from '../../src/modules/reservations/repositories/reservation.repository';
import { Language, RemainderStatus } from '../../src/common/enums';

// Spinning up a real Postgres and running migrations can take longer than
// Jest's 5s default, especially on a cold Docker image pull.
jest.setTimeout(120_000);

/**
 * The pricing snapshot insertHold now requires. Irrelevant to what this spec
 * asserts — it is about overlap detection and the exclusion constraint — so
 * the values are the platform defaults rather than anything meaningful.
 */
const PRICING_SNAPSHOT = {
  depositFloorBp: 3_000,
  depositRial: 0,
  guaranteeFeeRial: 0,
  remainderRial: 0,
  remainderStatus: RemainderStatus.NOT_DUE,
  commissionRateBp: 0,
  commissionApplies: false,
  cancelFarHours: 48,
  cancelNearHours: 24,
  cancelMidPenaltyBp: 5_000,
  disputeWindowHours: 24,
  providerCompensationRateBp: 1_000,
};

/**
 * Phase 2 Definition of Done smoke test: proves the repository layer (not
 * just raw TypeORM) round-trips correctly against a real Postgres, and that
 * insertHold/findManyOverlapping agree with the no_overlapping_reservations
 * exclusion constraint rather than silently swallowing it. Repository
 * classes are instantiated directly (not via Nest's DI) since every
 * constructor here is just one injected Repository<T> — this keeps the spec
 * fast and its failures unambiguous.
 */
describe('Repository smoke test (Phase 2 DoD)', () => {
  let container: StartedPostgreSqlContainer;
  let dataSource: DataSource;

  let clientRepository: ClientRepository;
  let providerRepository: ProviderRepository;
  let reservationRepository: ReservationRepository;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();

    dataSource = new DataSource({
      type: 'postgres',
      url: container.getConnectionUri(),
      entities,
      // Migrations are imported directly (not glob-matched dist/*.js) so
      // this spec exercises the real TS migration files without depending
      // on a prior `yarn build`. The list comes from src/database/migrations.ts:
      // an inline subset here had gone stale and left this spec running
      // against a schema missing columns the entities require.
      migrations: orderedMigrations,
      namingStrategy: new SnakeNamingStrategy(),
      synchronize: false,
    });

    await dataSource.initialize();
    await dataSource.runMigrations();

    clientRepository = new ClientRepository(dataSource.getRepository(Client));
    providerRepository = new ProviderRepository(
      dataSource.getRepository(Provider),
    );
    reservationRepository = new ReservationRepository(
      dataSource.getRepository(Reservation),
    );
  });

  afterAll(async () => {
    await dataSource.destroy();
    await container.stop();
  });

  it('ClientRepository.createVerified + findByPhone round-trip', async () => {
    const created = await clientRepository.createVerified(
      '+989120000010',
      Language.FA,
    );
    const found = await clientRepository.findByPhone('+989120000010');

    expect(found?.id).toBe(created.id);
    expect(found?.phoneVerifiedAt).not.toBeNull();
    expect(found?.preferredLang).toBe(Language.FA);
  });

  it('ReservationRepository.insertHold + findManyOverlapping agree with each other', async () => {
    const provider = await providerRepository.createVerified(
      '+989120000020',
      Language.FA,
    );
    const client = await clientRepository.createVerified(
      '+989120000030',
      Language.FA,
    );

    const start = new Date('2026-09-01T09:00:00Z');
    const end = new Date('2026-09-01T10:00:00Z');

    const held = await dataSource.transaction((em) =>
      reservationRepository.insertHold(
        {
          providerId: provider.id,
          clientId: client.id,
          startTime: start,
          endTime: end,
          totalPriceRial: 200_000,
          bookingFeeRial: 0,
          ...PRICING_SNAPSHOT,
          totalDurationMin: 60,
          holdExpiresAt: new Date(Date.now() + 5 * 60_000),
        },
        em,
      ),
    );

    const overlapping = await reservationRepository.findManyOverlapping(
      provider.id,
      start,
      end,
    );
    expect(overlapping.map((r) => r.id)).toContain(held.id);

    // The exclusion-constraint backstop: a second overlapping hold must be
    // rejected with 23P01, and insertHold must NOT swallow that error.
    await expect(
      dataSource.transaction((em) =>
        reservationRepository.insertHold(
          {
            providerId: provider.id,
            clientId: client.id,
            startTime: start,
            endTime: end,
            totalPriceRial: 100_000,
            bookingFeeRial: 0,
            ...PRICING_SNAPSHOT,
            totalDurationMin: 60,
            holdExpiresAt: new Date(),
          },
          em,
        ),
      ),
    ).rejects.toMatchObject({ code: '23P01' });
  });
});
