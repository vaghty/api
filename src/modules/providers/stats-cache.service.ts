import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/** Fixed by D4-T01, deliberately not configurable — see the class comment. */
export const STATS_CACHE_TTL_SECONDS = 60;

/**
 * A 60-second Redis cache in front of the three stats aggregates.
 *
 * ── WHY CACHE AT ALL ──────────────────────────────────────────────────────
 *
 * Every stats read is several GROUP BY passes over a provider's whole
 * booking history within a window. That is cheap once and expensive on a
 * dashboard that a provider leaves open, or that remounts on every tab
 * switch. 60 seconds is long enough to collapse a mount storm into one query
 * and short enough that a provider who just marked an appointment complete
 * sees it before they wonder whether the button worked.
 *
 * ── WHY REDIS AND NOT A MAP ───────────────────────────────────────────────
 *
 * PublicCacheService next door is a plain in-process Map, and its own comment
 * notes that this stops being correct behind more than one instance. That
 * trade was acceptable there because a stale public profile is cosmetic.
 * Here the value is per-provider and the deployment is the thing that will
 * change first, so this one goes to Redis from the start — it is the same
 * client pattern SlotLockService already uses.
 *
 * ── WHY FAILURES ARE SWALLOWED ────────────────────────────────────────────
 *
 * A cache that can take the endpoint down with it is worse than no cache. If
 * Redis is unreachable, `get` returns a miss and `set` gives up quietly: the
 * provider sees their numbers, slower. Nothing here is a source of truth, so
 * there is nothing to be careful about losing.
 */
@Injectable()
export class StatsCacheService implements OnModuleDestroy {
  private readonly logger = new Logger(StatsCacheService.name);
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    this.redis = new Redis(config.getOrThrow<string>('redis.url'));
    // Without this, an unreachable Redis emits unhandled 'error' events and
    // takes the process down — for a cache.
    this.redis.on('error', (error: Error) => {
      this.logger.warn(`stats cache unavailable: ${error.message}`);
    });
  }

  /**
   * The key carries every input that changes the answer. A key that omitted
   * the window would serve August's numbers for September, which is the kind
   * of bug that looks like a data problem for a week before anyone suspects
   * the cache.
   */
  key(providerId: string, kind: string, parts: readonly string[]): string {
    return `stats:${kind}:${providerId}:${parts.join(':')}`;
  }

  async get<T>(key: string): Promise<T | undefined> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as T) : undefined;
    } catch {
      return undefined;
    }
  }

  async set(key: string, value: unknown): Promise<void> {
    try {
      await this.redis.set(
        key,
        JSON.stringify(value),
        'EX',
        STATS_CACHE_TTL_SECONDS,
      );
    } catch {
      // Deliberately silent: see the class comment.
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }
}
