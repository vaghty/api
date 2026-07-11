import { Injectable } from '@nestjs/common';
import { PublicProviderResponse } from './dto/public-provider.response';

/** Fixed per docs/roadmap.md Phase 9 — a tunable would invite "just bump the TTL" as a fix for staleness bugs instead of fixing the actual cause. */
const PROFILE_CACHE_TTL_MS = 60_000;

interface CacheEntry {
  value: PublicProviderResponse;
  expiresAt: number;
}

/**
 * In-memory cache for GET /public/providers/:username profile responses
 * only — availability/next-available are NEVER cached (staleness there means
 * booking collisions and support tickets, per docs/roadmap.md Phase 9). A
 * plain Map with lazy expiry-on-read is explicitly sufficient for v1's
 * single-instance deployment; this stops being correct the moment the app
 * runs behind more than one process/instance, at which point this needs to
 * move to Redis.
 *
 * `invalidate` has no caller yet — it's the exact hook Phase 15's admin
 * suspend/approve flow will call so a status change is visible immediately
 * instead of waiting out up to 60s of stale cache. Building it now means
 * Phase 15 needs zero changes to this file.
 */
@Injectable()
export class PublicCacheService {
  private readonly store = new Map<string, CacheEntry>();

  get(username: string): PublicProviderResponse | undefined {
    const entry = this.store.get(username);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(username);
      return undefined;
    }
    return entry.value;
  }

  set(username: string, value: PublicProviderResponse): void {
    this.store.set(username, {
      value,
      expiresAt: Date.now() + PROFILE_CACHE_TTL_MS,
    });
  }

  invalidate(username: string): void {
    this.store.delete(username);
  }
}
