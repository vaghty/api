import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { VandarCredentialRepository } from './repositories/vandar-credential.repository';
import { VandarCredential } from './entities/vandar-credential.entity';

/** Vandar's documented lifetimes: access 5 days, refresh 10. */
const ACCESS_TOKEN_TTL_MS = 5 * 24 * 60 * 60 * 1000;
const REFRESH_TOKEN_TTL_MS = 10 * 24 * 60 * 60 * 1000;

/**
 * Refresh once the access token has less than this left. Two days of slack
 * against a five-day life means a full weekend of failed refreshes still
 * leaves room to notice and intervene before anything breaks.
 */
const REFRESH_WHEN_REMAINING_MS = 48 * 60 * 60 * 1000;

const LOCK_KEY = 'vandar:token:refresh-lock';
const LOCK_TTL_SECONDS = 30;
const LOCK_WAIT_TOTAL_MS = 10_000;
const LOCK_POLL_INTERVAL_MS = 250;

export interface TokenFreshness {
  readonly outcome: 'rotated' | 'not_due' | 'failed';
  readonly accessTokenExpiresAt: Date | null;
  readonly refreshTokenExpiresAt: Date | null;
  readonly hoursUntilAccessExpiry: number | null;
  readonly rotationCount: number | null;
  /** False once the refresh token is close enough to death to need a human. */
  readonly healthy: boolean;
}

const RELEASE_IF_OWNER = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

/**
 * Owns the rotating Vandar Bearer token pair.
 *
 * Everything here exists to survive one specific hazard: **refreshing rotates
 * the pair and kills the old one.** If two workers refresh at the same time,
 * the second presents a refresh token the first already invalidated, and the
 * platform loses API access entirely until a human reissues from the
 * dashboard. That is a total payout outage caused purely by concurrency, so
 * refreshes are serialized behind a Redis lock and every path re-reads the
 * database after acquiring it — the holder may have rotated while we waited,
 * in which case there is nothing left to do.
 *
 * The database is authoritative. Env supplies only the bootstrap pair, used
 * once; after the first rotation the env values are dead and must never be
 * written back (see the repository's seedIfAbsent).
 */
@Injectable()
export class VandarTokenService implements OnModuleDestroy {
  private readonly logger = new Logger(VandarTokenService.name);
  private readonly redis: Redis;

  constructor(
    private readonly config: ConfigService,
    private readonly credentials: VandarCredentialRepository,
  ) {
    this.redis = new Redis(config.getOrThrow<string>('redis.url'));
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }

  private businessName(): string {
    return this.config.getOrThrow<string>('payment.vandar.businessName');
  }

  /**
   * Seed the stored pair from env on first use. Idempotent and safe to call
   * on every boot: it never overwrites an existing row.
   *
   * Expiry is estimated from "now" rather than read from the token, because
   * Vandar's dashboard-issued pair carries no issue timestamp we can see. The
   * estimate is deliberately conservative in the only direction that matters
   * — refreshing sooner than strictly needed is free; refreshing too late is
   * an outage.
   */
  async bootstrap(): Promise<void> {
    const accessToken = this.config.get<string>(
      'payment.vandar.bootstrapAccessToken',
    );
    const refreshToken = this.config.get<string>(
      'payment.vandar.bootstrapRefreshToken',
    );
    if (!accessToken || !refreshToken) {
      this.logger.warn(
        'No bootstrap Vandar token pair configured; Bearer-authenticated calls will fail until one is provided.',
      );
      return;
    }

    const now = Date.now();
    const seeded = await this.credentials.seedIfAbsent({
      businessName: this.businessName(),
      accessToken,
      refreshToken,
      accessTokenExpiresAt: new Date(now + ACCESS_TOKEN_TTL_MS),
      refreshTokenExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS),
    });
    this.logger.log(
      seeded
        ? 'Seeded Vandar credentials from the bootstrap pair.'
        : 'Vandar credentials already stored; bootstrap pair ignored (it is stale by design).',
    );
  }

  /**
   * A usable access token, refreshing first if it is close to expiry.
   * Every Bearer call goes through this.
   */
  async getAccessToken(): Promise<string> {
    const stored = await this.requireStored();
    if (this.needsRefresh(stored)) {
      const refreshed = await this.refresh('proactive');
      return refreshed.accessToken;
    }
    return stored.accessToken;
  }

  /**
   * Force a rotation after a 401, then hand back the new token so the caller
   * can retry exactly once. Separate from the proactive path because a 401
   * means our expiry estimate was wrong, not that the clock says so.
   */
  async refreshAfterUnauthorized(): Promise<string> {
    const refreshed = await this.refresh('unauthorized');
    return refreshed.accessToken;
  }

  /**
   * What the scheduled job calls. Rotates only when the access token is
   * inside the refresh window, so the job is cheap to run often — the common
   * case is a single indexed read and nothing else.
   *
   * Never throws: a failure here must not kill the worker or poison the
   * repeatable schedule. It reports the outcome and lets the next tick try
   * again, which is the right behaviour for a transient network blip and
   * escalates via `refreshTokenExpiresAt` for anything worse.
   */
  async ensureFresh(): Promise<TokenFreshness> {
    try {
      const stored = await this.requireStored();
      if (!this.needsRefresh(stored)) {
        return this.describe(stored, 'not_due');
      }
      const rotated = await this.refresh('proactive');
      return this.describe(rotated, 'rotated');
    } catch (error) {
      this.logger.error(
        `Scheduled Vandar token refresh failed: ${(error as Error).message}`,
      );
      return {
        outcome: 'failed',
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
        hoursUntilAccessExpiry: null,
        rotationCount: null,
        healthy: false,
      };
    }
  }

  /**
   * Read-only view for the health endpoint. Reports unhealthy while the
   * refresh token is within a day of death, which is the last moment a human
   * can still fix it without an outage.
   */
  async getFreshness(): Promise<TokenFreshness> {
    try {
      return this.describe(await this.requireStored(), 'not_due');
    } catch {
      return {
        outcome: 'failed',
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
        hoursUntilAccessExpiry: null,
        rotationCount: null,
        healthy: false,
      };
    }
  }

  private describe(
    credential: VandarCredential,
    outcome: 'rotated' | 'not_due',
  ): TokenFreshness {
    const msUntilRefreshDeath =
      credential.refreshTokenExpiresAt.getTime() - Date.now();
    return {
      outcome,
      accessTokenExpiresAt: credential.accessTokenExpiresAt,
      refreshTokenExpiresAt: credential.refreshTokenExpiresAt,
      hoursUntilAccessExpiry: Math.round(
        (credential.accessTokenExpiresAt.getTime() - Date.now()) / 3_600_000,
      ),
      rotationCount: credential.rotationCount,
      // A refresh token with under a day left is the alarm, not the access
      // token: the access token can always be replaced while the refresh
      // token lives, and cannot be replaced at all once it does not.
      healthy: msUntilRefreshDeath > 24 * 60 * 60 * 1000,
    };
  }

  private needsRefresh(credential: VandarCredential): boolean {
    return (
      credential.accessTokenExpiresAt.getTime() - Date.now() <
      REFRESH_WHEN_REMAINING_MS
    );
  }

  private async requireStored(): Promise<VandarCredential> {
    const stored = await this.credentials.findByBusiness(this.businessName());
    if (!stored) {
      throw new Error(
        'No Vandar credentials stored. Set VANDAR_ACCESS_TOKEN / VANDAR_REFRESH_TOKEN and restart to seed them.',
      );
    }
    return stored;
  }

  private async refresh(
    trigger: 'proactive' | 'unauthorized',
  ): Promise<VandarCredential> {
    const lockToken = randomUUID();
    const acquired = await this.acquireLock(lockToken);

    if (!acquired) {
      // Someone else is rotating. Wait for them rather than racing: a second
      // concurrent rotation would present an already-invalidated refresh
      // token and cost us API access altogether.
      const updated = await this.awaitAnotherRotation();
      if (updated) {
        return updated;
      }
      throw new Error(
        'Timed out waiting for another worker to refresh the Vandar token.',
      );
    }

    try {
      // Re-read under the lock: the previous holder may have just rotated,
      // in which case our earlier read was stale and no call is needed.
      const current = await this.requireStored();
      if (trigger === 'proactive' && !this.needsRefresh(current)) {
        return current;
      }
      if (current.refreshTokenExpiresAt.getTime() <= Date.now()) {
        // Nothing the application can do from here.
        this.logger.error(
          'Vandar REFRESH TOKEN HAS EXPIRED. There is no API recovery: an owner or manager must reissue the pair from the Vandar dashboard (docs/vandar.md §11.2). Payouts and refunds are down until then.',
        );
        throw new Error(
          'Vandar refresh token expired; manual reissue required',
        );
      }

      const pair = await this.requestNewPair(current.refreshToken);
      const now = Date.now();
      await this.credentials.rotate(this.businessName(), {
        accessToken: pair.access_token,
        refreshToken: pair.refresh_token,
        accessTokenExpiresAt: new Date(now + pair.expires_in * 1000),
        refreshTokenExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS),
      });
      this.logger.log(`Rotated Vandar token pair (trigger=${trigger}).`);
      return this.requireStored();
    } finally {
      await this.releaseLock(lockToken);
    }
  }

  /** Bare fetch, not the shared HTTP client: refreshing is the one call that must not need a token. */
  private async requestNewPair(refreshToken: string): Promise<{
    access_token: string;
    refresh_token: string;
    expires_in: number;
  }> {
    const baseUrl = this.config.getOrThrow<string>('payment.vandar.baseUrl');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${baseUrl}/v3/refreshtoken`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ refreshtoken: refreshToken }),
        signal: controller.signal,
      });
      const body = (await response.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!response.ok || typeof body.access_token !== 'string') {
        throw new Error(
          `Vandar token refresh failed: HTTP ${response.status} ${JSON.stringify(body)}`,
        );
      }
      return {
        access_token: body.access_token,
        // Vandar returns a new refresh token on every rotation; fall back to
        // the current one only if the field is somehow absent.
        refresh_token:
          typeof body.refresh_token === 'string'
            ? body.refresh_token
            : refreshToken,
        // Fall back to the documented 5 days if the field is missing.
        expires_in:
          typeof body.expires_in === 'number'
            ? body.expires_in
            : ACCESS_TOKEN_TTL_MS / 1000,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  private async acquireLock(lockToken: string): Promise<boolean> {
    const result = await this.redis.set(
      LOCK_KEY,
      lockToken,
      'EX',
      LOCK_TTL_SECONDS,
      'NX',
    );
    return result === 'OK';
  }

  /** Compare-and-delete, so a slow holder cannot free a lock someone else now owns. */
  private async releaseLock(lockToken: string): Promise<void> {
    await this.redis.eval(RELEASE_IF_OWNER, 1, LOCK_KEY, lockToken);
  }

  /** Poll for the other worker's rotation to land, up to the wait budget. */
  private async awaitAnotherRotation(): Promise<VandarCredential | null> {
    const deadline = Date.now() + LOCK_WAIT_TOTAL_MS;
    const before = await this.requireStored();
    while (Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, LOCK_POLL_INTERVAL_MS),
      );
      const current = await this.requireStored();
      if (current.accessToken !== before.accessToken) {
        return current;
      }
    }
    return null;
  }
}
