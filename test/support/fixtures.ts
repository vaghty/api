import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { Provider } from '../../src/modules/providers/entities/provider.entity';
import { Service } from '../../src/modules/providers/entities/service.entity';
import { WorkingHours } from '../../src/modules/providers/entities/working-hours.entity';
import { Client } from '../../src/modules/clients/entities/client.entity';
import { ProviderRepository } from '../../src/modules/providers/repositories/provider.repository';
import { ServiceRepository } from '../../src/modules/providers/repositories/service.repository';
import { WorkingHoursRepository } from '../../src/modules/providers/repositories/working-hours.repository';
import { ClientRepository } from '../../src/modules/clients/repositories/client.repository';
import { Language, ProviderStatus } from '../../src/common/enums';

/**
 * Fixture builders shared by every integration/e2e spec. Each one inserts
 * through the REAL repository classes (not raw `dataSource.getRepository(X)
 * .save(...)`) so fixtures stay correct if an entity default or a
 * placeholder-derivation rule ever changes — the repositories are the single
 * source of truth for how a row is constructed, and specs shouldn't
 * reimplement that.
 *
 * A monotonic counter keeps every phone number/username unique across a
 * single test file even after `truncateAll()` resets table identity
 * sequences (phone/username uniqueness is enforced independently of the
 * sequence-based `id`).
 */
let fixtureCounter = 0;
function nextSeq(): number {
  fixtureCounter += 1;
  return fixtureCounter;
}

/**
 * A VALID Iranian mobile: +98 then 9XXXXXXXXX, thirteen characters in all.
 * Padding to 9 digits here would produce a fourteen-character number that
 * normalizeIranPhone rejects — harmless while nothing re-normalizes a stored
 * phone, and a mystifying VALIDATION_ERROR the moment something does.
 */
export function nextProviderPhone(): string {
  return `+9891${String(nextSeq()).padStart(8, '0')}`;
}

export function nextClientPhone(): string {
  return `+9893${String(nextSeq()).padStart(8, '0')}`;
}

export interface Fixtures {
  createPendingProvider(overrides?: {
    preferredLang?: Language;
  }): Promise<Provider>;
  createApprovedProvider(overrides?: {
    preferredLang?: Language;
  }): Promise<Provider>;
  approveProvider(providerId: string): Promise<Provider>;
  suspendProvider(providerId: string): Promise<Provider>;
  createClient(overrides?: { preferredLang?: Language }): Promise<Client>;
  createService(
    providerId: string,
    overrides?: {
      name?: string;
      durationMin?: number;
      priceRial?: number;
      /** Per-service deposit floor in basis points; defaults to the platform 30%. */
      depositFloorBp?: number;
    },
  ): Promise<Service>;
  /** Sets a full-week, 09:00-20:00 template so any daytime slot is bookable by default. */
  createFullWeekWorkingHours(providerId: string): Promise<WorkingHours[]>;
  mintAccessToken(payload: {
    sub: string;
    role: 'client' | 'provider' | 'admin';
    phone: string;
  }): string;
}

export function createFixtures(
  dataSource: DataSource,
  jwt: JwtService,
): Fixtures {
  const providerRepository = new ProviderRepository(
    dataSource.getRepository(Provider),
  );
  const serviceRepository = new ServiceRepository(
    dataSource.getRepository(Service),
  );
  const workingHoursRepository = new WorkingHoursRepository(
    dataSource.getRepository(WorkingHours),
  );
  const clientRepository = new ClientRepository(
    dataSource.getRepository(Client),
  );

  return {
    async createPendingProvider(overrides = {}) {
      return providerRepository.createVerified(
        nextProviderPhone(),
        overrides.preferredLang ?? Language.FA,
      );
    },

    async createApprovedProvider(overrides = {}) {
      const provider = await providerRepository.createVerified(
        nextProviderPhone(),
        overrides.preferredLang ?? Language.FA,
      );
      return providerRepository.updateStatus(
        provider.id,
        ProviderStatus.APPROVED,
      );
    },

    async approveProvider(providerId: string) {
      return providerRepository.updateStatus(
        providerId,
        ProviderStatus.APPROVED,
      );
    },

    async suspendProvider(providerId: string) {
      return providerRepository.updateStatus(
        providerId,
        ProviderStatus.SUSPENDED,
      );
    },

    async createClient(overrides = {}) {
      return clientRepository.createVerified(
        nextClientPhone(),
        overrides.preferredLang ?? Language.FA,
      );
    },

    async createService(providerId, overrides = {}) {
      return serviceRepository.insert({
        providerId,
        name: overrides.name ?? `Haircut ${randomUUID().slice(0, 6)}`,
        durationMin: overrides.durationMin ?? 30,
        priceRial: overrides.priceRial ?? 500_000,
        depositFloorBp: overrides.depositFloorBp ?? 3_000,
      });
    },

    async createFullWeekWorkingHours(providerId) {
      const rows = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
        dayOfWeek,
        startTime: '09:00',
        endTime: '20:00',
      }));
      return dataSource.transaction((em) =>
        workingHoursRepository.replaceAllForProvider(providerId, rows, em),
      );
    },

    mintAccessToken(payload) {
      return jwt.sign(payload);
    },
  };
}
