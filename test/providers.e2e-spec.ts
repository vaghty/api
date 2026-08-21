import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { VersioningType } from '@nestjs/common';
import { I18nValidationPipe } from 'nestjs-i18n';
import { JwtService } from '@nestjs/jwt';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { entities } from '../src/database/entities';
import { orderedMigrations } from '../src/database/migrations';
import { Provider } from '../src/modules/providers/entities/provider.entity';
import { ProviderPhoto } from '../src/modules/providers/entities/provider-photo.entity';
import { Service } from '../src/modules/providers/entities/service.entity';
import { Exception } from '../src/modules/providers/entities/exception.entity';
import { Client } from '../src/modules/clients/entities/client.entity';
import { Reservation } from '../src/modules/reservations/entities/reservation.entity';
import { ProviderRepository } from '../src/modules/providers/repositories/provider.repository';
import { ServiceRepository } from '../src/modules/providers/repositories/service.repository';
import { ExceptionRepository } from '../src/modules/providers/repositories/exception.repository';
import { ProviderPhotoRepository } from '../src/modules/providers/repositories/provider-photo.repository';
import { ClientRepository } from '../src/modules/clients/repositories/client.repository';
import {
  ExceptionType,
  Language,
  ReservationStatus,
} from '../src/common/enums';

jest.setTimeout(120_000);

/**
 * Phase 7 (Providers module) HTTP-level Definition of Done. Boots the real
 * AppModule against a testcontainer Postgres, mirroring main.ts's bootstrap
 * (multipart limits, static /uploads serving, global pipe/filter,
 * versioning) so route behavior matches production exactly. JWTs are minted
 * directly (JwtStrategy trusts the signed payload with no DB lookup — see
 * src/common/strategies/jwt.strategy.ts), and rows are seeded directly via
 * repositories rather than through the OTP flow, since Phase 5's /auth/*
 * business logic isn't what this file is testing.
 *
 * The DB-only atomicity guarantees (working-hours transaction rollback,
 * service FK RESTRICT) live in test/db/providers-repository.spec.ts instead
 * — see that file's header for why.
 */
describe('Providers module (e2e)', () => {
  let container: StartedPostgreSqlContainer;
  let app: NestFastifyApplication;
  let jwt: JwtService;
  let dataSource: DataSource;
  let uploadDir: string;

  let providerRepository: ProviderRepository;
  let serviceRepository: ServiceRepository;
  let exceptionRepository: ExceptionRepository;
  let providerPhotoRepository: ProviderPhotoRepository;
  let clientRepository: ClientRepository;

  const savedEnv: Record<string, string | undefined> = {};
  function overrideEnv(vars: Record<string, string>) {
    for (const [key, value] of Object.entries(vars)) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
  }

  let seedCounter = 0;
  function nextProviderPhone(): string {
    seedCounter += 1;
    return `+9891${String(seedCounter).padStart(8, '0')}`;
  }
  function nextClientPhone(): string {
    seedCounter += 1;
    return `+9893${String(seedCounter).padStart(8, '0')}`;
  }
  async function seedProvider(): Promise<Provider> {
    return providerRepository.createVerified(nextProviderPhone(), Language.FA);
  }
  function providerToken(provider: Provider): string {
    return jwt.sign({
      sub: provider.id,
      role: 'provider',
      phone: provider.phone,
    });
  }
  function clientToken(): string {
    return jwt.sign({
      sub: randomUUID(),
      role: 'client',
      phone: nextClientPhone(),
    });
  }

  function jpegBuffer(size = 1024): Buffer {
    const buf = Buffer.alloc(size, 0x11);
    buf[0] = 0xff;
    buf[1] = 0xd8;
    buf[2] = 0xff;
    return buf;
  }
  function pngBuffer(size = 1024): Buffer {
    const buf = Buffer.alloc(size, 0x11);
    buf[0] = 0x89;
    buf[1] = 0x50;
    buf[2] = 0x4e;
    buf[3] = 0x47;
    return buf;
  }
  function webpBuffer(size = 1024): Buffer {
    const buf = Buffer.alloc(size, 0x11);
    buf.write('RIFF', 0, 'ascii');
    buf.write('WEBP', 8, 'ascii');
    return buf;
  }
  function fakeExeBuffer(size = 1024): Buffer {
    const buf = Buffer.alloc(size, 0x11);
    buf[0] = 0x4d; // 'M' — real MZ DOS-header magic bytes, renamed with a .jpg name below.
    buf[1] = 0x5a; // 'Z'
    return buf;
  }

  const API = '/api/v1/providers/me';

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();

    const setup = new DataSource({
      type: 'postgres',
      url: container.getConnectionUri(),
      entities,
      migrations: orderedMigrations,
      namingStrategy: new SnakeNamingStrategy(),
      synchronize: false,
    });
    await setup.initialize();
    await setup.runMigrations();
    await setup.destroy(); // Nest opens its own connection below

    uploadDir = mkdtempSync(join(tmpdir(), 'vaghty-photos-'));

    overrideEnv({
      DATABASE_URL: container.getConnectionUri(),
      REDIS_URL: 'redis://localhost:6379', // unused (no BullMQ wired yet) — just satisfies Joi
      JWT_ACCESS_SECRET: 'e2e-test-access-secret-not-real',
      JWT_REFRESH_SECRET: 'e2e-test-refresh-secret-not-real',
      OTP_PEPPER: 'e2e-test-otp-pepper-0123456789',
      NODE_ENV: 'test',
      UPLOAD_DIR: uploadDir,
      UPLOAD_MAX_PHOTOS: '2', // keeps the photo-limit test cheap
    });

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );

    await app.register(multipart, {
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
      throwFileSizeLimit: false,
    });
    await app.register(fastifyStatic, {
      root: uploadDir,
      prefix: '/uploads/',
      decorateReply: false,
    });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new I18nValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    jwt = moduleRef.get(JwtService);
    dataSource = moduleRef.get(DataSource);

    // Seeding repositories are instantiated directly against the same
    // DataSource Nest is using (bypassing DI export visibility entirely),
    // matching the existing db-spec convention.
    providerRepository = new ProviderRepository(
      dataSource.getRepository(Provider),
    );
    serviceRepository = new ServiceRepository(
      dataSource.getRepository(Service),
    );
    exceptionRepository = new ExceptionRepository(
      dataSource.getRepository(Exception),
    );
    providerPhotoRepository = new ProviderPhotoRepository(
      dataSource.getRepository(ProviderPhoto),
    );
    clientRepository = new ClientRepository(dataSource.getRepository(Client));
  });

  afterAll(async () => {
    await app.close();
    await container.stop();
    rmSync(uploadDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe('role rejection: a client JWT gets 403 on every /providers/me/* route', () => {
    const routes: Array<{
      method: 'get' | 'post' | 'patch' | 'put' | 'delete';
      path: string;
    }> = [
      { method: 'get', path: '' },
      { method: 'patch', path: '' },
      { method: 'post', path: '/username' },
      { method: 'post', path: '/photos' },
      { method: 'delete', path: `/photos/${randomUUID()}` },
      { method: 'get', path: '/services' },
      { method: 'post', path: '/services' },
      { method: 'patch', path: `/services/${randomUUID()}` },
      { method: 'delete', path: `/services/${randomUUID()}` },
      { method: 'get', path: '/working-hours' },
      { method: 'put', path: '/working-hours' },
      { method: 'get', path: '/exceptions' },
      { method: 'post', path: '/exceptions' },
      { method: 'delete', path: `/exceptions/${randomUUID()}` },
      { method: 'get', path: '/reservations' },
    ];

    it.each(routes)(
      '$method $path -> 403 FORBIDDEN',
      async ({ method, path }) => {
        const res = await request(app.getHttpServer())
          [method](`${API}${path}`)
          .set('Authorization', `Bearer ${clientToken()}`)
          .send({});
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      },
    );
  });

  describe('foreign provider ownership -> 404 (never 403)', () => {
    it('a service owned by another provider -> 404 on PATCH and DELETE', async () => {
      const providerA = await seedProvider();
      const providerB = await seedProvider();
      const tokenA = providerToken(providerA);
      const serviceB = await serviceRepository.insert({
        providerId: providerB.id,
        name: "Provider B's Cut",
        durationMin: 30,
        priceRial: 100_000,
      });

      const patchRes = await request(app.getHttpServer())
        .patch(`${API}/services/${serviceB.id}`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ name: 'Hijacked' });
      expect(patchRes.status).toBe(404);
      expect(patchRes.body.error.code).toBe('NOT_FOUND');

      const deleteRes = await request(app.getHttpServer())
        .delete(`${API}/services/${serviceB.id}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(deleteRes.status).toBe(404);
    });

    it('a photo owned by another provider -> 404 on DELETE', async () => {
      const providerA = await seedProvider();
      const providerB = await seedProvider();
      const tokenA = providerToken(providerA);
      const photoB = await providerPhotoRepository.insert({
        providerId: providerB.id,
        url: `/uploads/${providerB.id}/${randomUUID()}.jpg`,
        sortOrder: 0,
      });

      const res = await request(app.getHttpServer())
        .delete(`${API}/photos/${photoB.id}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('an exception owned by another provider -> 404 on DELETE', async () => {
      const providerA = await seedProvider();
      const providerB = await seedProvider();
      const tokenA = providerToken(providerA);
      const exceptionB = await exceptionRepository.insert({
        providerId: providerB.id,
        date: '2027-06-01',
        type: ExceptionType.DAY_OFF,
      });

      const res = await request(app.getHttpServer())
        .delete(`${API}/exceptions/${exceptionB.id}`)
        .set('Authorization', `Bearer ${tokenA}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });
  });

  describe('username: set-once, blocklist, taken, concurrent race', () => {
    it('a blocklisted username -> 422 USERNAME_RESERVED', async () => {
      const provider = await seedProvider();
      const res = await request(app.getHttpServer())
        .post(`${API}/username`)
        .set('Authorization', `Bearer ${providerToken(provider)}`)
        .send({ username: 'admin' });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('USERNAME_RESERVED');
    });

    it('sets once, rejects a second attempt, and blocks a duplicate from another provider', async () => {
      const providerA = await seedProvider();
      const tokenA = providerToken(providerA);
      const desired = `sara_barber_${randomUUID().slice(0, 8)}`;

      const first = await request(app.getHttpServer())
        .post(`${API}/username`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ username: desired });
      expect(first.status).toBe(200);
      expect(first.body.username).toBe(desired);

      const second = await request(app.getHttpServer())
        .post(`${API}/username`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ username: `${desired}_again` });
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('USERNAME_ALREADY_SET');

      const providerB = await seedProvider();
      const taken = await request(app.getHttpServer())
        .post(`${API}/username`)
        .set('Authorization', `Bearer ${providerToken(providerB)}`)
        .send({ username: desired });
      expect(taken.status).toBe(409);
      expect(taken.body.error.code).toBe('USERNAME_TAKEN');
    });

    it('a concurrent race for the same username resolves to exactly one 200 and one 409 USERNAME_TAKEN', async () => {
      const providerC = await seedProvider();
      const providerD = await seedProvider();
      const desired = `race_${randomUUID().slice(0, 8)}`;

      const settled = await Promise.allSettled([
        request(app.getHttpServer())
          .post(`${API}/username`)
          .set('Authorization', `Bearer ${providerToken(providerC)}`)
          .send({ username: desired }),
        request(app.getHttpServer())
          .post(`${API}/username`)
          .set('Authorization', `Bearer ${providerToken(providerD)}`)
          .send({ username: desired }),
      ]);

      const statuses = settled
        .map((r) => (r.status === 'fulfilled' ? r.value.status : -1))
        .sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
    });
  });

  describe('photo upload', () => {
    it('accepts a real jpeg/png/webp and returns a /uploads/{providerId}/... url', async () => {
      for (const [buf, filename, contentType] of [
        [jpegBuffer(), 'photo.jpg', 'image/jpeg'],
        [pngBuffer(), 'photo.png', 'image/png'],
        [webpBuffer(), 'photo.webp', 'image/webp'],
      ] as const) {
        const provider = await seedProvider();
        const res = await request(app.getHttpServer())
          .post(`${API}/photos`)
          .set('Authorization', `Bearer ${providerToken(provider)}`)
          .attach('file', buf, { filename, contentType });

        expect(res.status).toBe(201);
        expect(res.body.url).toMatch(new RegExp(`^/uploads/${provider.id}/`));
      }
    });

    it('rejects a renamed .exe (wrong magic bytes) -> 422 INVALID_FILE_TYPE regardless of claimed name/type', async () => {
      const provider = await seedProvider();
      const res = await request(app.getHttpServer())
        .post(`${API}/photos`)
        .set('Authorization', `Bearer ${providerToken(provider)}`)
        .attach('file', fakeExeBuffer(), {
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('INVALID_FILE_TYPE');
    });

    it('rejects a 6 MB file -> 413 FILE_TOO_LARGE', async () => {
      const provider = await seedProvider();
      const res = await request(app.getHttpServer())
        .post(`${API}/photos`)
        .set('Authorization', `Bearer ${providerToken(provider)}`)
        .attach('file', jpegBuffer(6 * 1024 * 1024), {
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        });
      expect(res.status).toBe(413);
      expect(res.body.error.code).toBe('FILE_TOO_LARGE');
    });

    it('rejects the 3rd photo once UPLOAD_MAX_PHOTOS (overridden to 2 for this suite) is reached', async () => {
      const provider = await seedProvider();
      const token = providerToken(provider);

      for (let i = 0; i < 2; i++) {
        const ok = await request(app.getHttpServer())
          .post(`${API}/photos`)
          .set('Authorization', `Bearer ${token}`)
          .attach('file', jpegBuffer(), {
            filename: `photo-${i}.jpg`,
            contentType: 'image/jpeg',
          });
        expect(ok.status).toBe(201);
      }

      const third = await request(app.getHttpServer())
        .post(`${API}/photos`)
        .set('Authorization', `Bearer ${token}`)
        .attach('file', jpegBuffer(), {
          filename: 'photo-2.jpg',
          contentType: 'image/jpeg',
        });
      expect(third.status).toBe(422);
      expect(third.body.error.code).toBe('PHOTO_LIMIT_REACHED');
    });

    it('lands the file under UPLOAD_DIR/{providerId}/ and serves it at /uploads/..., then removes both on delete', async () => {
      const provider = await seedProvider();
      const token = providerToken(provider);

      const uploadRes = await request(app.getHttpServer())
        .post(`${API}/photos`)
        .set('Authorization', `Bearer ${token}`)
        .attach('file', jpegBuffer(), {
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        });
      expect(uploadRes.status).toBe(201);

      const url: string = uploadRes.body.url;
      const relativePath = url.replace('/uploads/', '');
      expect(existsSync(join(uploadDir, relativePath))).toBe(true);

      const served = await request(app.getHttpServer()).get(url);
      expect(served.status).toBe(200);

      const del = await request(app.getHttpServer())
        .delete(`${API}/photos/${uploadRes.body.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(del.status).toBe(204);

      expect(existsSync(join(uploadDir, relativePath))).toBe(false);
      const afterDelete = await request(app.getHttpServer()).get(url);
      expect(afterDelete.status).toBe(404);
    });
  });

  describe('PUT /working-hours', () => {
    it('overlapping ranges -> 422 WORKING_HOURS_OVERLAP, template unchanged (rejected before any DB write)', async () => {
      const provider = await seedProvider();
      const token = providerToken(provider);

      const before = await request(app.getHttpServer())
        .get(`${API}/working-hours`)
        .set('Authorization', `Bearer ${token}`);
      expect(before.status).toBe(200);

      const res = await request(app.getHttpServer())
        .put(`${API}/working-hours`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          ranges: [
            { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
            { dayOfWeek: 1, startTime: '12:00', endTime: '15:00' },
          ],
        });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('WORKING_HOURS_OVERLAP');

      const after = await request(app.getHttpServer())
        .get(`${API}/working-hours`)
        .set('Authorization', `Bearer ${token}`);
      expect(after.body).toEqual(before.body);
    });

    it('a split day (2 non-overlapping ranges) round-trips', async () => {
      const provider = await seedProvider();
      const token = providerToken(provider);

      const put = await request(app.getHttpServer())
        .put(`${API}/working-hours`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          ranges: [
            { dayOfWeek: 3, startTime: '09:00', endTime: '13:00' },
            { dayOfWeek: 3, startTime: '14:00', endTime: '18:00' },
          ],
        });
      expect(put.status).toBe(200);
      const putDay3 = put.body.workingHours.find(
        (d: { dayOfWeek: number }) => d.dayOfWeek === 3,
      );
      expect(putDay3.ranges).toHaveLength(2);

      const get = await request(app.getHttpServer())
        .get(`${API}/working-hours`)
        .set('Authorization', `Bearer ${token}`);
      const getDay3 = get.body.find(
        (d: { dayOfWeek: number }) => d.dayOfWeek === 3,
      );
      expect(getDay3.ranges).toHaveLength(2);
    });
  });

  describe('POST /exceptions', () => {
    it('rejects a past date -> 422 EXCEPTION_IN_PAST', async () => {
      const provider = await seedProvider();
      const res = await request(app.getHttpServer())
        .post(`${API}/exceptions`)
        .set('Authorization', `Bearer ${providerToken(provider)}`)
        .send({ date: '2020-01-01', type: 'day_off' });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('EXCEPTION_IN_PAST');
    });

    it('creates a future day_off override', async () => {
      const provider = await seedProvider();
      const res = await request(app.getHttpServer())
        .post(`${API}/exceptions`)
        .set('Authorization', `Bearer ${providerToken(provider)}`)
        .send({ date: '2027-06-01', type: 'day_off' });
      expect(res.status).toBe(201);
      expect(res.body.exception.type).toBe('day_off');
    });
  });

  describe('service soft-delete', () => {
    it('DELETE deactivates (active:false) without removing the row from GET /services', async () => {
      const provider = await seedProvider();
      const token = providerToken(provider);

      const created = await request(app.getHttpServer())
        .post(`${API}/services`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: "Men's Haircut", durationMin: 30, priceRial: 500_000 });
      expect(created.status).toBe(201);

      const del = await request(app.getHttpServer())
        .delete(`${API}/services/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(del.status).toBe(204);

      const list = await request(app.getHttpServer())
        .get(`${API}/services`)
        .set('Authorization', `Bearer ${token}`);
      const found = list.body.find(
        (s: { id: string }) => s.id === created.body.id,
      );
      expect(found).toBeDefined();
      expect(found.active).toBe(false);
    });
  });

  describe('GET /reservations — phone-exposure rule (docs/vaghty.md §12)', () => {
    it('omits clientPhone for a held reservation, includes it once confirmed', async () => {
      const provider = await seedProvider();
      const token = providerToken(provider);
      const client = await clientRepository.createVerified(
        nextClientPhone(),
        Language.FA,
      );

      const held = await dataSource.getRepository(Reservation).save(
        dataSource.getRepository(Reservation).create({
          providerId: provider.id,
          clientId: client.id,
          startTime: new Date('2026-11-01T09:00:00Z'),
          endTime: new Date('2026-11-01T09:30:00Z'),
          totalPriceRial: 300_000,
          totalDurationMin: 30,
          status: ReservationStatus.HELD,
        }),
      );
      const confirmed = await dataSource.getRepository(Reservation).save(
        dataSource.getRepository(Reservation).create({
          providerId: provider.id,
          clientId: client.id,
          startTime: new Date('2026-11-02T09:00:00Z'),
          endTime: new Date('2026-11-02T09:30:00Z'),
          totalPriceRial: 300_000,
          totalDurationMin: 30,
          status: ReservationStatus.CONFIRMED,
        }),
      );

      const res = await request(app.getHttpServer())
        .get(`${API}/reservations`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);

      const heldRow = res.body.items.find(
        (r: { id: string }) => r.id === held.id,
      );
      const confirmedRow = res.body.items.find(
        (r: { id: string }) => r.id === confirmed.id,
      );
      expect(heldRow.clientPhone).toBeUndefined();
      expect(confirmedRow.clientPhone).toBe(client.phone);
    });
  });
});
