import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { entities } from '../../src/database/entities';
import { InitialSchema1783387893601 } from '../../src/database/migrations/1783387893601-InitialSchema';
import { AddExclusionConstraints1783387953601 } from '../../src/database/migrations/1783387953601-AddExclusionConstraints';
import { Provider } from '../../src/modules/providers/entities/provider.entity';
import { WorkingHours } from '../../src/modules/providers/entities/working-hours.entity';
import { Service } from '../../src/modules/providers/entities/service.entity';
import { Client } from '../../src/modules/clients/entities/client.entity';
import { Reservation } from '../../src/modules/reservations/entities/reservation.entity';
import { ReservationLineItem } from '../../src/modules/reservations/entities/reservation-line-item.entity';
import { WorkingHoursRepository } from '../../src/modules/providers/repositories/working-hours.repository';
import { ProviderCategory, ProviderStatus, ReservationStatus } from '../../src/common/enums';

jest.setTimeout(120_000);

/**
 * Phase 7 Definition of Done, the two items that are genuinely about
 * repository/DB-level atomicity rather than HTTP behavior (the HTTP-level
 * items live in test/providers.e2e-spec.ts):
 *  - working-hours PUT: split-day round-trip, and a kill-mid-transaction
 *    case that leaves the old template fully intact
 *  - service "delete": existing line-item references stay intact — proven
 *    here at the strongest possible level, a raw hard-delete attempt
 *    rejected by Postgres's own FK RESTRICT constraint.
 */
describe('Providers module — repository/DB-level guarantees (Phase 7 DoD)', () => {
  let container: StartedPostgreSqlContainer;
  let dataSource: DataSource;
  let workingHoursRepository: WorkingHoursRepository;

  let providerCounter = 0;
  async function seedProvider(): Promise<Provider> {
    providerCounter += 1;
    const repo = dataSource.getRepository(Provider);
    return repo.save(
      repo.create({
        username: `wh-test-provider-${providerCounter}`,
        phone: `+9891900000${String(providerCounter).padStart(2, '0')}`,
        displayName: `WH Test Provider ${providerCounter}`,
        category: ProviderCategory.BARBER,
        status: ProviderStatus.APPROVED,
      }),
    );
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();

    dataSource = new DataSource({
      type: 'postgres',
      url: container.getConnectionUri(),
      entities,
      // Migrations are imported directly (not glob-matched dist/*.js) so this
      // spec exercises the real TS migration files without depending on a
      // prior `yarn build`.
      migrations: [InitialSchema1783387893601, AddExclusionConstraints1783387953601],
      namingStrategy: new SnakeNamingStrategy(),
      synchronize: false,
    });

    await dataSource.initialize();
    await dataSource.runMigrations();

    workingHoursRepository = new WorkingHoursRepository(
      dataSource.getRepository(WorkingHours),
    );
  });

  afterAll(async () => {
    await dataSource.destroy();
    await container.stop();
  });

  describe('WorkingHoursRepository.replaceAllForProvider', () => {
    it('split-day round-trip: two non-overlapping ranges for the same day both persist', async () => {
      const provider = await seedProvider();

      const saved = await dataSource.transaction((em) =>
        workingHoursRepository.replaceAllForProvider(
          provider.id,
          [
            { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
            { dayOfWeek: 1, startTime: '14:00', endTime: '18:00' },
          ],
          em,
        ),
      );

      expect(saved).toHaveLength(2);
      const rows = await workingHoursRepository.listByProvider(provider.id);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => [r.dayOfWeek, r.startTime, r.endTime])).toEqual(
        expect.arrayContaining([
          [1, '09:00:00', '13:00:00'],
          [1, '14:00:00', '18:00:00'],
        ]),
      );
    });

    it('kill-mid-transaction: a failed replace (overlap rejected by the DB) leaves the old template fully intact', async () => {
      const provider = await seedProvider();

      // Seed an initial template directly (bypassing replaceAllForProvider,
      // so this row's survival is entirely evidence of the *next* call's
      // atomicity, not a side effect of how it was created).
      await dataSource.getRepository(WorkingHours).save(
        dataSource.getRepository(WorkingHours).create({
          providerId: provider.id,
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '17:00',
        }),
      );

      // This rows array overlaps internally (day 2, 09:00-12:00 and
      // 11:00-14:00). WorkingHoursService.validateRanges() would normally
      // catch this before ever reaching the repository — calling the
      // repository directly, bypassing that pre-check, is what actually
      // proves replaceAllForProvider's OWN atomicity contract: the delete
      // it already ran must roll back together with the insert that the
      // no_overlapping_working_hours EXCLUDE constraint rejects.
      await expect(
        dataSource.transaction((em) =>
          workingHoursRepository.replaceAllForProvider(
            provider.id,
            [
              { dayOfWeek: 2, startTime: '09:00', endTime: '12:00' },
              { dayOfWeek: 2, startTime: '11:00', endTime: '14:00' },
            ],
            em,
          ),
        ),
      ).rejects.toMatchObject({ code: '23P01' });

      // The delete inside that doomed transaction must have been rolled back
      // too — the original Monday 09:00-17:00 row is still exactly there.
      const rows = await workingHoursRepository.listByProvider(provider.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        dayOfWeek: 1,
        startTime: '09:00:00',
        endTime: '17:00:00',
      });
    });
  });

  describe('Service soft-delete: existing line-item references stay intact', () => {
    it('rejects a raw hard-delete of a Service referenced by a ReservationLineItem (FK RESTRICT)', async () => {
      const provider = await seedProvider();
      const client = await dataSource
        .getRepository(Client)
        .save(
          dataSource
            .getRepository(Client)
            .create({ phone: `+98935${String(providerCounter).padStart(6, '0')}` }),
        );

      const service = await dataSource.getRepository(Service).save(
        dataSource.getRepository(Service).create({
          providerId: provider.id,
          name: "Men's Haircut",
          durationMin: 30,
          priceRial: 500_000,
        }),
      );

      const reservation = await dataSource.getRepository(Reservation).save(
        dataSource.getRepository(Reservation).create({
          providerId: provider.id,
          clientId: client.id,
          startTime: new Date('2026-09-01T09:00:00Z'),
          endTime: new Date('2026-09-01T09:30:00Z'),
          totalPriceRial: 500_000,
          totalDurationMin: 30,
          status: ReservationStatus.COMPLETED,
        }),
      );

      await dataSource.getRepository(ReservationLineItem).save(
        dataSource.getRepository(ReservationLineItem).create({
          reservationId: reservation.id,
          serviceId: service.id,
          serviceNameSnapshot: service.name,
          durationMinSnapshot: service.durationMin,
          priceRialSnapshot: service.priceRial,
        }),
      );

      // Simulates what would happen if some future code violated the
      // "services are only ever soft-deleted" rule: Postgres itself must
      // refuse it, independent of ServiceRepository having no delete method.
      await expect(
        dataSource.getRepository(Service).delete({ id: service.id }),
      ).rejects.toMatchObject({ code: '23503' });

      // The service row (and therefore the line item's reference) is untouched.
      const stillThere = await dataSource
        .getRepository(Service)
        .findOne({ where: { id: service.id } });
      expect(stillThere).not.toBeNull();
    });
  });
});
