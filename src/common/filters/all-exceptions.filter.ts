import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  ValidationError,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { EntityNotFoundError } from 'typeorm';
import { I18nContext, I18nValidationException } from 'nestjs-i18n';
import { ErrorResponse } from '../interfaces/error-response.interface';
import { DomainException } from '../exceptions/domain.exception';
import { ErrorCode, ErrorCodes } from '../exceptions/error-codes';
import { isPostgresErrorCode } from '../utils/postgres-error.util';

/**
 * A pre-routing Fastify failure that is the client's fault.
 *
 * Fastify signals these with a plain Error carrying a numeric `statusCode`
 * rather than an HttpException, because they are raised by the content-type
 * parser before Nest ever sees the request. Only 4xx is claimed here — a 5xx
 * carrying a statusCode is still a genuine server fault and must keep its
 * stack logged by the unknown branch.
 */
function isClientSideFastifyError(exception: unknown): boolean {
  if (typeof exception !== 'object' || exception === null) return false;
  const status = (exception as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' && status >= 400 && status < 500;
}

interface Rendered {
  status: number;
  body: ErrorResponse;
}

/** A raw `pg` driver error carries these fields alongside the SQLSTATE `code`. */
interface PostgresError {
  code: string;
  table?: string;
  constraint?: string;
  detail?: string;
  message?: string;
  stack?: string;
}

/**
 * Statuses thrown by Nest's own machinery (guards, the throttler, unmatched
 * routes) that don't originate from a DomainException. Anything not listed
 * here means a DomainException should have been thrown instead of a raw
 * HttpException — logged as a warning rather than silently guessed at.
 */
const STATUS_TO_CODE: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
};

function isPostgresError(
  exception: unknown,
  sqlstate: string,
): exception is PostgresError {
  return isPostgresErrorCode(exception, sqlstate);
}

/**
 * The single place every thrown error becomes the one response envelope:
 * { error: { code, message, details? } }. Constructed directly in main.ts
 * (`new AllExceptionsFilter()`, no DI) so it can catch errors thrown before
 * Nest's DI container is involved. Language comes from
 * I18nContext.current(host) — populated by I18nMiddleware, which I18nModule
 * registers globally ahead of every route, so context is always available
 * for a real HTTP request by the time a filter runs.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();
    const request = ctx.getRequest<FastifyRequest>();
    const i18n = I18nContext.current(host);

    const { status, body } = this.dispatch(exception, i18n, request);
    response.status(status).send(body);
  }

  /** One guard clause per branch, in the order docs/roadmap.md §3.4 numbers them. */
  private dispatch(
    exception: unknown,
    i18n: I18nContext | undefined,
    request: FastifyRequest,
  ): Rendered {
    if (exception instanceof DomainException) {
      return this.renderDomainException(exception, i18n);
    }
    if (exception instanceof I18nValidationException) {
      return this.renderValidationException(exception, i18n);
    }
    if (isPostgresError(exception, '23P01')) {
      return this.renderExclusionViolation(exception, i18n);
    }
    if (isPostgresError(exception, '23505')) {
      return this.renderUniqueViolation(exception, i18n, request);
    }
    if (exception instanceof EntityNotFoundError) {
      return this.renderNotFound(i18n);
    }
    if (exception instanceof HttpException) {
      return this.renderHttpException(exception, i18n);
    }
    if (isClientSideFastifyError(exception)) {
      return this.renderBadRequest(i18n);
    }
    return this.renderUnknown(exception, i18n, request);
  }

  // --- Branch: Fastify wire-level 4xx ---------------------------------------
  /**
   * Fastify raises plain Errors carrying a numeric `statusCode` for failures
   * that happen before routing — a malformed JSON body, an oversized payload,
   * an unsupported media type. They are not HttpExceptions, so without this
   * branch they fall through to renderUnknown and surface as a 500, telling
   * the client the server broke when in fact the request did.
   */
  private renderBadRequest(i18n: I18nContext | undefined): Rendered {
    return this.toResponse('VALIDATION_ERROR', i18n);
  }

  // --- Branch: DomainException ----------------------------------------------
  private renderDomainException(
    exception: DomainException,
    i18n: I18nContext | undefined,
  ): Rendered {
    return this.toResponse(exception.code, i18n, exception.args);
  }

  // --- Branch: I18nValidationException (thrown by I18nValidationPipe) ------
  private renderValidationException(
    exception: I18nValidationException,
    i18n: I18nContext | undefined,
  ): Rendered {
    // I18nValidationPipe's default exceptionFactory (i18nValidationErrorFactory)
    // already translates every constraint message itself, using
    // I18nContext.current() at throw time — which always resolves for an
    // HTTP request, since I18nMiddleware runs ahead of every route. That
    // makes errorsAlreadyTranslated effectively always true here; the
    // fallback below only guards against a theoretical misconfiguration
    // rather than a real code path, so it surfaces the raw messages instead
    // of silently discarding them.
    if (!exception.errorsAlreadyTranslated) {
      this.logger.warn(
        'I18nValidationException arrived with untranslated errors — falling back to raw messages.',
      );
    }
    const details = this.flattenValidationErrors(exception.errors);
    return this.toResponse('VALIDATION_ERROR', i18n, undefined, details);
  }

  /** Recurses into nested-DTO ValidationError.children too. */
  private flattenValidationErrors(errors: ValidationError[]): string[] {
    const messages: string[] = [];
    for (const error of errors) {
      if (error.constraints) {
        messages.push(...Object.values(error.constraints));
      }
      if (error.children?.length) {
        messages.push(...this.flattenValidationErrors(error.children));
      }
    }
    return messages;
  }

  // --- Branch: Postgres 23P01 (exclusion constraint) ------------------------
  private renderExclusionViolation(
    exception: PostgresError,
    i18n: I18nContext | undefined,
  ): Rendered {
    // Constraint names are hand-chosen in the Phase 1 migration
    // (AddExclusionConstraints) specifically so this mapping can be done by
    // name rather than guesswork — a race losing this constraint is an
    // EXPECTED outcome of concurrent booking/schedule edits, never a 500.
    const code: ErrorCode =
      exception.constraint === 'no_overlapping_working_hours'
        ? 'WORKING_HOURS_OVERLAP'
        : 'SLOT_UNAVAILABLE';
    return this.toResponse(code, i18n);
  }

  // --- Branch: Postgres 23505 (unique violation) ----------------------------
  private renderUniqueViolation(
    exception: PostgresError,
    i18n: I18nContext | undefined,
    request: FastifyRequest,
  ): Rendered {
    // Postgres's own `detail` message names the exact column
    // ("Key (username)=(x) already exists."). Matching on that text is more
    // durable than matching exception.constraint's opaque auto-generated
    // hash name (the providers.username unique index is unnamed in the
    // entity, so TypeORM generates something like "IDX_adfd567f..." that
    // would silently need updating on every re-migration).
    const isUsernameConflict =
      exception.table === 'providers' &&
      exception.detail?.startsWith('Key (username)');

    if (isUsernameConflict) {
      return this.toResponse('USERNAME_TAKEN', i18n);
    }

    // Any OTHER unique violation reaching an HTTP handler means an
    // application-level uniqueness check is missing upstream — never paper
    // over it with a friendly message; log full detail, request id included.
    this.logger.error(
      `[requestId=${request.id}] Unhandled unique violation on "${exception.table}" ` +
        `(constraint=${exception.constraint}): ${exception.message}`,
      exception.stack,
    );
    return this.toResponse('INTERNAL_SERVER_ERROR', i18n);
  }

  // --- Branch: TypeORM EntityNotFoundError ----------------------------------
  private renderNotFound(i18n: I18nContext | undefined): Rendered {
    // TypeORM's own message ("Could not find any entity of type ...") is
    // English-only internals — never shown; only the translated catalog
    // message is.
    return this.toResponse('NOT_FOUND', i18n);
  }

  // --- Branch: any other HttpException (guards, throttler, Nest's own 404) -
  private renderHttpException(
    exception: HttpException,
    i18n: I18nContext | undefined,
  ): Rendered {
    const status = exception.getStatus();
    const code = STATUS_TO_CODE[status];
    if (!code) {
      this.logger.warn(
        `Unmapped HttpException status ${status} (${exception.message}) — ` +
          'consider throwing a DomainException instead.',
      );
      return this.toResponse('INTERNAL_SERVER_ERROR', i18n);
    }
    return this.toResponse(code, i18n);
  }

  // --- Branch: everything else — never leak internals -----------------------
  private renderUnknown(
    exception: unknown,
    i18n: I18nContext | undefined,
    request: FastifyRequest,
  ): Rendered {
    const err =
      exception instanceof Error ? exception : new Error(String(exception));
    this.logger.error(
      `[requestId=${request.id}] Unhandled exception: ${err.message}`,
      err.stack,
    );
    return this.toResponse('INTERNAL_SERVER_ERROR', i18n);
  }

  // --- Shared helpers ---------------------------------------------------------
  private toResponse(
    code: ErrorCode,
    i18n: I18nContext | undefined,
    args?: Record<string, unknown>,
    details?: string[],
  ): Rendered {
    return {
      status: ErrorCodes[code].status,
      body: {
        error: {
          code,
          message: this.safeTranslate(i18n, `errors.${code}`, args),
          ...(details ? { details } : {}),
        },
      },
    };
  }

  private safeTranslate(
    i18n: I18nContext | undefined,
    key: string,
    args?: Record<string, unknown>,
  ): string {
    if (!i18n) {
      // Should never happen for a real HTTP request — I18nModule installs
      // I18nMiddleware globally, so context exists before any filter can
      // fire. If this logs, i18n itself is misconfigured; fail safe with
      // the raw key rather than crash inside the crash handler.
      this.logger.error(
        `I18nContext missing while translating '${key}' — is I18nModule registered?`,
      );
      return key;
    }
    return i18n.translate(key, { args });
  }
}
