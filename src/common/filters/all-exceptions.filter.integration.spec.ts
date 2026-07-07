import { Body, Controller, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { IsString } from 'class-validator';
import {
  AcceptLanguageResolver,
  HeaderResolver,
  I18nModule,
  I18nValidationPipe,
  QueryResolver,
  i18nValidationMessage,
} from 'nestjs-i18n';
import { join } from 'node:path';
import { AllExceptionsFilter } from './all-exceptions.filter';

/**
 * No real controllers/DTOs exist anywhere in the app yet (feature modules
 * land in later phases) — this throwaway controller/DTO exists only so this
 * spec can drive I18nValidationPipe + AllExceptionsFilter together through a
 * real Nest+Fastify request cycle, proving the two cooperate correctly
 * end-to-end (Phase 3 DoD item 4).
 */
class SampleDto {
  @IsString({ message: i18nValidationMessage('validation.string') })
  name!: string;
}

@Controller('sample')
class SampleController {
  @Post()
  create(@Body() dto: SampleDto) {
    return dto;
  }
}

describe('I18nValidationPipe + AllExceptionsFilter (real wiring)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'fa',
          loaderOptions: {
            path: join(__dirname, '..', '..', 'i18n'),
            watch: false,
          },
          resolvers: [
            new QueryResolver(['lang']),
            new HeaderResolver(['x-lang']),
            AcceptLanguageResolver,
          ],
        }),
      ],
      controllers: [SampleController],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    app.useGlobalPipes(
      new I18nValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(() => app.close());

  it('returns VALIDATION_ERROR with a Farsi detail by default', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sample',
      payload: { name: 123 },
    });
    const body = JSON.parse(res.payload);

    expect(res.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toEqual([expect.stringContaining('باید')]);
  });

  it('returns the English detail when ?lang=en is used', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sample?lang=en',
      payload: { name: 123 },
    });
    const body = JSON.parse(res.payload);

    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toEqual([
      expect.stringContaining('must be a string'),
    ]);
  });

  it('returns a translated 404 for an unmatched route', async () => {
    const res = await app.inject({ method: 'GET', url: '/does-not-exist' });
    const body = JSON.parse(res.payload);

    expect(res.statusCode).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
  });
});
