import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AcceptLanguageResolver, I18nModule, QueryResolver } from 'nestjs-i18n';
import { join } from 'node:path';
import request from 'supertest';
import { CommonAuthModule } from '../../src/common/common-auth.module';
import { JwtAuthGuard } from '../../src/common/guards/jwt-auth.guard';
import { CurrentUser } from '../../src/common/decorators/current-user.decorator';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { JwtPayload } from '../../src/common/interfaces/jwt-payload.interface';

const SECRET = 'integration-test-access-secret';

/** A throwaway protected route: the DoD's "protected dummy route". */
@Controller()
class ProtectedController {
  @Get('protected')
  @UseGuards(JwtAuthGuard)
  whoami(@CurrentUser() user: JwtPayload) {
    return { sub: user.sub, role: user.role };
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [() => ({ jwt: { accessSecret: SECRET, accessTtl: '15m' } })],
    }),
    I18nModule.forRoot({
      fallbackLanguage: 'fa',
      loaderOptions: { path: join(process.cwd(), 'src/i18n'), watch: false },
      resolvers: [new QueryResolver(['lang']), AcceptLanguageResolver],
    }),
    PassportModule,
    JwtModule.register({ secret: SECRET, signOptions: { expiresIn: '15m' } }),
    CommonAuthModule,
  ],
  controllers: [ProtectedController],
})
class JwtTestModule {}

/**
 * Proves the Phase 4 JWT plumbing end to end: a hand-signed token authenticates
 * against a guarded route, and a token that fails verification (wrong secret /
 * expired) is rejected by JwtAuthGuard and rendered as the standard 401
 * UNAUTHORIZED envelope by AllExceptionsFilter. No database is involved.
 */
describe('JWT auth (integration)', () => {
  let app: NestFastifyApplication;
  let jwt: JwtService;

  const payload: JwtPayload = {
    sub: 'client-1',
    role: 'client',
    phone: '+989123456789',
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [JwtTestModule],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    jwt = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts a correctly-signed token (200) and exposes the payload', async () => {
    const token = jwt.sign(payload);
    const res = await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toEqual({ sub: 'client-1', role: 'client' });
  });

  it('rejects a token signed with the wrong secret → 401 UNAUTHORIZED envelope', async () => {
    const token = jwt.sign(payload, { secret: 'the-wrong-secret' });
    const res = await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(typeof res.body.error.message).toBe('string');
  });

  it('rejects an expired token → 401 UNAUTHORIZED envelope', async () => {
    const token = jwt.sign(payload, { expiresIn: '-10s' });
    const res = await request(app.getHttpServer())
      .get('/protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects a missing token → 401 UNAUTHORIZED envelope', async () => {
    const res = await request(app.getHttpServer())
      .get('/protected')
      .expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});
