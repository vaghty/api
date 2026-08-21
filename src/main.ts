import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { VersioningType, Logger } from '@nestjs/common';
import { I18nValidationPipe } from 'nestjs-i18n';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { mkdirSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { CacheControlInterceptor } from './common/interceptors/cache-control.interceptor';

/**
 * What Fastify may believe about X-Forwarded-For.
 *
 * `trustProxy: true` trusts EVERY hop, which means `request.ip` is derived from
 * a header the client controls — and `@nestjs/throttler` keys its buckets on
 * `request.ip`. That made every IP rate limit in the application bypassable
 * with one header, verified against the running service: three requests from
 * the real IP counted 58→57→56, while three requests carrying different
 * spoofed X-Forwarded-For values each reported a full budget of 59. The OTP
 * tier is the expensive one — it is the outer bound on Kavenegar SMS spend.
 * See docs/mvp/04-technical-debt-and-hardening.md S1.
 *
 * So: trust a named CIDR list, or a single hop when a reverse proxy is known to
 * sit directly in front, and nothing at all in development where there is no
 * proxy and the header is purely attacker-supplied.
 *
 * The ingress must also OVERWRITE rather than append —
 * `proxy_set_header X-Forwarded-For $remote_addr`, never
 * `$proxy_add_x_forwarded_for`, which preserves the attacker's value ahead of
 * the real one.
 */
function resolveTrustProxy(isProd: boolean): boolean | string[] | number {
  const cidrs = (process.env.TRUSTED_PROXY_CIDRS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (cidrs.length > 0) {
    // Guard against the footgun the env comment warns about, in case the Joi
    // schema is ever relaxed: these values reach Fastify directly.
    if (cidrs.some((c) => c.toLowerCase() === 'true' || c === '*')) {
      throw new Error(
        'TRUSTED_PROXY_CIDRS contains `true` or `*`. Trusting every hop voids ' +
          'every IP rate limit, including the OTP SMS-spend cap.',
      );
    }
    return cidrs;
  }

  // No list configured. In production assume exactly one reverse proxy hop —
  // the standard deployment — rather than silently trusting nothing, which
  // would key every limit on the proxy's own IP and rate-limit the whole world
  // as a single client.
  return isProd ? 1 : false;
}

async function bootstrap() {
  const isProduction = process.env.NODE_ENV === 'production';
  const fastifyAdapter = new FastifyAdapter({
    trustProxy: resolveTrustProxy(isProduction),
  });

  // Treat an empty JSON body as `{}` instead of failing the request.
  //
  // Fastify's default parser throws "Body cannot be empty when content-type is
  // set to 'application/json'", which the exception filter can only render as
  // a 500 — the parser runs before routing, so no DomainException is involved.
  // Several endpoints legitimately take no body (cancel, confirm,
  // calendar-feed rotate), and any client that sets the header anyway — a
  // stale cached frontend build, curl, a third-party integration — would hit
  // it. An absent body on a route whose DTO requires fields still fails
  // properly, at validation, with a 400 that names the missing fields.
  //
  // Paired with `bodyParser: false` on NestFactory.create below: Nest's
  // Fastify adapter registers its own 'application/json' parser during
  // app.init(), and Fastify refuses a duplicate outright
  // (FST_ERR_CTP_ALREADY_PRESENT), which fails bootstrap. Opting out of Nest's
  // registration leaves this one in sole charge of JSON. Multipart is
  // unaffected — @fastify/multipart registers its own parser separately
  // below.
  fastifyAdapter
    .getInstance()
    .addContentTypeParser(
      'application/json',
      { parseAs: 'string' },
      (_req, body: string, done) => {
        if (body === undefined || body === null || body.trim() === '') {
          done(null, {});
          return;
        }
        try {
          done(null, JSON.parse(body));
        } catch {
          // A raw SyntaxError carries no status, so it renders as a 500 —
          // wrong, since malformed JSON is a client mistake. Fastify reads
          // `statusCode` off the error at the wire level, which is exactly
          // what Nest's own parser does; an HttpException does not survive
          // the trip because parser errors are raised before routing.
          const malformed = Object.assign(new Error('Malformed JSON body'), {
            statusCode: 400,
          });
          done(malformed, undefined);
        }
      },
    );

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    fastifyAdapter,
    // See the content-type parser above — this stops Nest registering a
    // competing 'application/json' parser.
    { bodyParser: false },
  );

  const port = parseInt(process.env.PORT || '3000', 10);
  const isDev = process.env.NODE_ENV !== 'production';

  // Morgan-style access log for every request/response, including ones that
  // never reach a Nest controller (404s, malformed requests) — the
  // LoggingInterceptor below only sees requests that match a route.
  const accessLogger = new Logger('HTTP');

  fastifyAdapter.getInstance().addHook('onResponse', (request, reply, done) => {
    accessLogger.log(
      `${request.method} ${request.url} ${reply.statusCode} ${reply.elapsedTime.toFixed(0)}ms`,
    );
    done();
  });

  await app.register(helmet);

  await app.register(cors, {
    origin: isDev ? true : (process.env.CORS_ORIGIN?.split(',') ?? false),
  });

  app.setGlobalPrefix('api');

  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    // Without this, @fastify/multipart throws RequestFileTooLargeError out of
    // toBuffer() instead of truncating — PhotosService.upload relies on
    // reading file.file.truncated *after* toBuffer() resolves.
    throwFileSizeLimit: false,
  });

  // Portfolio photos are stored on local disk (StoragePort's v1 adapter) and
  // served as immutable static files. Filenames are UUIDs, so aggressive
  // caching is safe — a "changed" photo is always a new file, never an
  // overwrite of an existing URL.
  const uploadDir = process.env.UPLOAD_DIR ?? './uploads';
  const uploadRoot = isAbsolute(uploadDir)
    ? uploadDir
    : join(process.cwd(), uploadDir);
  mkdirSync(uploadRoot, { recursive: true });
  await app.register(fastifyStatic, {
    root: uploadRoot,
    prefix: '/uploads/',
    decorateReply: false,
    immutable: true,
    maxAge: '30d',
  });

  // Global pipes — I18nValidationPipe throws I18nValidationException instead
  // of BadRequestException; AllExceptionsFilter below owns turning that into
  // the { error: { code, message, details } } envelope. Do NOT also register
  // I18nValidationExceptionFilter — that would double-handle it.
  app.useGlobalPipes(
    new I18nValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Global filters
  app.useGlobalFilters(new AllExceptionsFilter());

  // Global interceptors. CacheControlInterceptor runs FIRST so its headers are
  // set before anything can short-circuit the chain — a cached authenticated
  // response on a shared proxy is a data-leak, not a performance nuisance.
  app.useGlobalInterceptors(
    new CacheControlInterceptor(),
    new LoggingInterceptor(),
  );

  // Versioning
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });

  // Swagger — disabled in production unless explicitly opted in behind admin auth later (Phase 14)
  if (isDev) {
    const config = new DocumentBuilder()
      .setTitle('Vaghty API')
      .setDescription('The Vaghty reservation platform API')
      .setVersion('1.0')
      .addBearerAuth()
      .addTag('health', 'Liveness/readiness — unauthenticated, unthrottled')
      .addTag('auth', 'OTP request/verify, refresh, logout')
      .addTag('clients', "A client's own profile and reservation history")
      .addTag(
        'providers',
        'Provider self-service: profile, photos, services, working hours, exceptions, calendar',
      )
      .addTag(
        'public',
        'Unauthenticated vaghty.com/:username surface — profile, availability, next-available',
      )
      .addTag(
        'reservations',
        'The booking lifecycle: hold, confirm, cancel, reschedule, outcome, dispute',
      )
      .addTag(
        'payments',
        'Gateway callback (public) and authenticated payment status lookup',
      )
      .addTag(
        'payouts',
        "A provider's own payout history and the admin's aggregation trio",
      )
      .addTag(
        'admin',
        'Provider approval, dispute resolution, oversight lists, KPI metrics',
      )
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document, { useGlobalPrefix: true });
  }

  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');
  Logger.log(
    `Application is running on: http://localhost:${port}/api/v1/health`,
    'Bootstrap',
  );

  Logger.log(
    `Application is running on: http://localhost:${port}/api/docs`,
    'Bootstrap',
  );
}

bootstrap().catch((err) => {
  console.error('Failed to bootstrap application:', err);
  process.exit(1);
});
