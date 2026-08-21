import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { entities } from '../../src/database/entities';
import { orderedMigrations } from '../../src/database/migrations';
import { Provider } from '../../src/modules/providers/entities/provider.entity';
import { Client } from '../../src/modules/clients/entities/client.entity';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import { WorkingHours } from '../../src/modules/providers/entities/working-hours.entity';
import {
  ProviderStatus,
  ProviderCategory,
  ReservationStatus,
} from '../../src/common/enums';

// Spinning up a real Postgres and running migrations can take longer than
// Jest's 5s default, especially on a cold Docker image pull.
jest.setTimeout(120_000);

/**
 * Proves the two Postgres EXCLUDE constraints from
 * AddExclusionConstraints1783387953601 actually behave the way the whole
 * booking flow depends on: no overlapping held/confirmed reservations per
 * provider, and no overlapping working-hours ranges per provider+day. This
 * is a database-level guarantee, so it must be tested against a real
 * Postgres (via testcontainers) — a mocked repository can't reproduce what
 * an EXCLUDE constraint actually rejects.
 */
describe('Postgres exclusion constraints', () => {
  let container: StartedPostgreSqlContainer;
  let dataSource: DataSource;

  let providerA: Provider;
  let providerB: Provider;
  let client: Client;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();

    dataSource = new DataSource({
      type: 'postgres',
      url: container.getConnectionUri(),
      entities,
      // Migrations are imported directly (not glob-matched dist/*.js) so this
      // spec exercises the real TS migration files without depending on a
      // prior `yarn build`.
      migrations: orderedMigrations,
      namingStrategy: new SnakeNamingStrategy(),
      synchronize: false,
    });

    await dataSource.initialize();
    await dataSource.runMigrations();

    const providerRepo = dataSource.getRepository(Provider);
    providerA = await providerRepo.save(
      providerRepo.create({
        username: 'provider-a',
        phone: '+989120000001',
        displayName: 'Provider A',
        category: ProviderCategory.BARBER,
        status: ProviderStatus.APPROVED,
      }),
    );
    providerB = await providerRepo.save(
      providerRepo.create({
        username: 'provider-b',
        phone: '+989120000002',
        displayName: 'Provider B',
        category: ProviderCategory.BARBER,
        status: ProviderStatus.APPROVED,
      }),
    );

    client = await dataSource
      .getRepository(Client)
      .save(
        dataSource.getRepository(Client).create({ phone: '+989350000001' }),
      );
  });

  afterAll(async () => {
    await dataSource.destroy();
    await container.stop();
  });

  /** Asserts a promise rejects with the Postgres exclusion-violation error code. */
  async function expectExclusionViolation(
    promise: Promise<unknown>,
  ): Promise<void> {
    await expect(promise).rejects.toMatchObject({ code: '23P01' });
  }

  function reservationAt(
    providerId: string,
    startHour: number,
    endHour: number,
    status: ReservationStatus = ReservationStatus.HELD,
  ) {
    const day = '2026-08-10';
    return dataSource.getRepository(Reservation).create({
      providerId,
      clientId: client.id,
      startTime: new Date(
        `${day}T${String(startHour).padStart(2, '0')}:00:00Z`,
      ),
      endTime: new Date(`${day}T${String(endHour).padStart(2, '0')}:00:00Z`),
      totalPriceRial: 100_000,
      // NOT NULL since the platform fee was introduced. Irrelevant to
      // what this spec asserts, but the schema requires it.
      bookingFeeRial: 0,
      totalDurationMin: (endHour - startHour) * 60,
      status,
    });
  }

  describe('no_overlapping_reservations', () => {
    it('rejects an overlapping held reservation for the same provider', async () => {
      const repo = dataSource.getRepository(Reservation);
      await repo.save(reservationAt(providerA.id, 9, 10));

      await expectExclusionViolation(
        repo.save(reservationAt(providerA.id, 9, 10)),
      );
    });

    it('rejects an overlapping confirmed reservation for the same provider', async () => {
      const repo = dataSource.getRepository(Reservation);
      await repo.save(
        reservationAt(providerA.id, 11, 12, ReservationStatus.HELD),
      );

      await expectExclusionViolation(
        repo.save(
          reservationAt(providerA.id, 11, 12, ReservationStatus.CONFIRMED),
        ),
      );
    });

    it('allows an overlapping row when the existing row is cancelled (terminal states exempt)', async () => {
      const repo = dataSource.getRepository(Reservation);
      await repo.save(
        reservationAt(providerA.id, 13, 14, ReservationStatus.CANCELLED_CLIENT),
      );

      await expect(
        repo.save(reservationAt(providerA.id, 13, 14)),
      ).resolves.toBeDefined();
    });

    it('allows an adjacent reservation — tstzrange is half-open [start, end)', async () => {
      const repo = dataSource.getRepository(Reservation);
      await repo.save(reservationAt(providerA.id, 15, 16));

      await expect(
        repo.save(reservationAt(providerA.id, 16, 17)),
      ).resolves.toBeDefined();
    });

    it('allows the same overlapping range for a different provider', async () => {
      const repo = dataSource.getRepository(Reservation);
      await repo.save(reservationAt(providerA.id, 17, 18));

      await expect(
        repo.save(reservationAt(providerB.id, 17, 18)),
      ).resolves.toBeDefined();
    });
  });

  describe('no_overlapping_working_hours', () => {
    it('rejects overlapping ranges for the same provider and day of week', async () => {
      const repo = dataSource.getRepository(WorkingHours);
      await repo.save(
        repo.create({
          providerId: providerA.id,
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '13:00',
        }),
      );

      await expectExclusionViolation(
        repo.save(
          repo.create({
            providerId: providerA.id,
            dayOfWeek: 1,
            startTime: '12:00',
            endTime: '14:00',
          }),
        ),
      );
    });

    it('allows the same range on a different day of week', async () => {
      const repo = dataSource.getRepository(WorkingHours);
      await repo.save(
        repo.create({
          providerId: providerA.id,
          dayOfWeek: 2,
          startTime: '09:00',
          endTime: '13:00',
        }),
      );

      await expect(
        repo.save(
          repo.create({
            providerId: providerA.id,
            dayOfWeek: 3,
            startTime: '09:00',
            endTime: '13:00',
          }),
        ),
      ).resolves.toBeDefined();
    });

    it('allows an adjacent range on the same day (lunch-break style split)', async () => {
      const repo = dataSource.getRepository(WorkingHours);
      await repo.save(
        repo.create({
          providerId: providerA.id,
          dayOfWeek: 4,
          startTime: '09:00',
          endTime: '13:00',
        }),
      );

      await expect(
        repo.save(
          repo.create({
            providerId: providerA.id,
            dayOfWeek: 4,
            startTime: '13:00',
            endTime: '15:00',
          }),
        ),
      ).resolves.toBeDefined();
    });
  });
});
