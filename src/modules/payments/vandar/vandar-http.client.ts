import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VandarTokenService } from './vandar-token.service';
import {
  isTransientVandarFailure,
  parseVandarError,
  VANDAR_SYNTHETIC_CODES,
} from './vandar-error';

/** Matches the existing Zarinpal adapter's budget. */
const REQUEST_TIMEOUT_MS = 15_000;

export type VandarResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly transient: boolean;
      readonly code: string;
      readonly message: string;
      readonly httpStatus: number;
    };

/**
 * Every HTTP call to Vandar goes through here.
 *
 * Three responsibilities the adapters should not each reinvent:
 *
 *  - **Auth.** IPG authenticates with a static key in the body; everything on
 *    api.vandar.io uses a rotating Bearer token. Adapters pick a method by
 *    calling `postIpg` or `bearer`, and never touch a token themselves.
 *  - **The 401 dance.** A 401 means our expiry estimate was wrong. The client
 *    refreshes once and replays the request once. Exactly once: a refresh
 *    loop against a genuinely revoked credential would hammer Vandar and
 *    still fail.
 *  - **Classification.** Failures come back as data, not exceptions, already
 *    labelled transient or permanent, so callers cannot accidentally retry an
 *    unlisted IP forever (docs/vandar.md §3.0).
 *
 * Never throws for a gateway-side failure — only for a programming error.
 */
@Injectable()
export class VandarHttpClient {
  private readonly logger = new Logger(VandarHttpClient.name);

  constructor(
    private readonly config: ConfigService,
    private readonly tokens: VandarTokenService,
  ) {}

  private businessName(): string {
    return this.config.getOrThrow<string>('payment.vandar.businessName');
  }

  private baseUrl(): string {
    return this.config.getOrThrow<string>('payment.vandar.baseUrl');
  }

  private ipgBaseUrl(): string {
    return this.config.getOrThrow<string>('payment.vandar.ipgBaseUrl');
  }

  /** Substitute `:business` so no adapter hand-builds a path. */
  businessPath(template: string): string {
    return `${this.baseUrl()}${template.replace(':business', this.businessName())}`;
  }

  /** IPG: static `api_key` in the body, no Bearer token. */
  async postIpg<T>(
    path: string,
    body: Record<string, unknown>,
  ): Promise<VandarResult<T>> {
    const apiKey = this.config.getOrThrow<string>('payment.vandar.apiKey');
    return this.send<T>('POST', `${this.ipgBaseUrl()}${path}`, {
      body: { ...body, api_key: apiKey },
    });
  }

  /** Bearer-authenticated call, with one refresh-and-replay on 401. */
  async bearer<T>(
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    body?: Record<string, unknown>,
  ): Promise<VandarResult<T>> {
    let token: string;
    try {
      token = await this.tokens.getAccessToken();
    } catch (error) {
      // No usable credential at all — permanent until a human acts, so it
      // must not be dressed up as something a retry could fix.
      return {
        ok: false,
        transient: false,
        code: VANDAR_SYNTHETIC_CODES.UNAUTHORIZED,
        message: (error as Error).message,
        httpStatus: 401,
      };
    }

    const first = await this.send<T>(method, url, { body, token });
    if (first.ok || first.httpStatus !== 401) {
      return first;
    }

    this.logger.warn(
      'Vandar returned 401; refreshing the token pair and replaying once.',
    );
    try {
      const refreshed = await this.tokens.refreshAfterUnauthorized();
      return await this.send<T>(method, url, { body, token: refreshed });
    } catch (error) {
      return {
        ok: false,
        transient: false,
        code: VANDAR_SYNTHETIC_CODES.UNAUTHORIZED,
        message: `token refresh failed: ${(error as Error).message}`,
        httpStatus: 401,
      };
    }
  }

  private async send<T>(
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    options: { body?: Record<string, unknown>; token?: string },
  ): Promise<VandarResult<T>> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.token
            ? { Authorization: `Bearer ${options.token}` }
            : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      const payload: unknown = await response.json().catch(() => null);

      // Vandar reports application failures with HTTP 200 and `status: 0` on
      // several endpoints, so the status code alone is not a verdict.
      const declaredFailure =
        payload !== null &&
        typeof payload === 'object' &&
        (payload as { status?: number }).status === 0;

      if (!response.ok || declaredFailure) {
        const parsed = parseVandarError(response.status, payload);
        const transient = isTransientVandarFailure(
          response.status,
          parsed.code,
        );
        this.logger.warn(
          `Vandar ${method} ${redactUrl(url)} -> HTTP ${response.status} ` +
            `code=${parsed.code} transient=${transient}: ${parsed.message}`,
        );
        return {
          ok: false,
          transient,
          code: parsed.code,
          message: parsed.message,
          httpStatus: response.status,
        };
      }

      if (payload === null) {
        return {
          ok: false,
          transient: false,
          code: VANDAR_SYNTHETIC_CODES.MALFORMED,
          message: 'Vandar returned a non-JSON body',
          httpStatus: response.status,
        };
      }

      return { ok: true, data: payload as T };
    } catch (error) {
      // Timeout, DNS, connection reset — the request never got a verdict, so
      // it is genuinely worth retrying.
      const message =
        (error as Error).name === 'AbortError'
          ? `timed out after ${REQUEST_TIMEOUT_MS}ms`
          : (error as Error).message;
      this.logger.warn(`Vandar ${method} ${redactUrl(url)} failed: ${message}`);
      return {
        ok: false,
        transient: true,
        code: VANDAR_SYNTHETIC_CODES.TRANSPORT,
        message,
        httpStatus: 0,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

/** Keep any token that ended up in a path out of the logs. */
function redactUrl(url: string): string {
  return url.replace(/\/v4\/[A-Za-z0-9]{8,}/, '/v4/<token>');
}
