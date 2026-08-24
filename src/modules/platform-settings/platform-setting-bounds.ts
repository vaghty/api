import { PlatformSettingKey } from '../../common/enums';
import {
  ALL_PLATFORM_SETTING_KEYS,
  PLATFORM_SETTING_DEFINITIONS,
} from './platform-setting-definitions';
import type { PlatformSettingsSnapshot } from './platform-settings.service';

export interface EffectiveBounds {
  readonly min: number;
  readonly max: number;
}

/**
 * The bounds that actually apply to each knob *right now* — its registered
 * range, narrowed by the cross-key invariants that depend on what the other
 * knobs currently say.
 *
 * ── WHY THIS IS NOT LEFT TO THE ADMIN UI ──────────────────────────────────
 *
 * `PlatformSettingsSnapshotResponse` already ships `min`/`max`/`unit` per key
 * so the UI "can validate client-side against exactly the same registry the
 * server enforces, rather than duplicating the numbers". That works for the
 * per-key ranges and stops at the two rules no per-key range can express:
 *
 *   CANCEL_FAR_HOURS      >  CANCEL_NEAR_HOURS
 *   MIN_DEPOSIT_FLOOR_BP  >= COMMISSION_RATE_BP
 *
 * Rendering those in the UI — which the plan requires, since a 400 arriving
 * after the operator has already committed to a number is not guidance — has
 * exactly two implementations: re-state the relationship in TypeScript, or
 * have the server say what the bound is. The first is the duplication the DTO
 * was designed to avoid, reintroduced one field deeper, and it drifts the
 * first time a third invariant is added here and nowhere else.
 *
 * So this function is the single expression of those rules, and
 * `assertCoherent` is a caller of it rather than a second copy. A rule added
 * here is enforced by the server and rendered by the UI in the same commit.
 *
 * ── BOTH SIDES OF EACH PAIR ARE NARROWED ──────────────────────────────────
 *
 * An invariant between two keys constrains both of them, and which one the
 * operator is editing decides which half they need to see. Someone raising
 * the commission rate needs to be told it cannot pass the deposit floor; the
 * server's own error names the floor instead, because it is written from the
 * floor's point of view. Reporting only the half the exception happens to
 * name would leave the other field free to be typed into and rejected.
 */
export function effectiveBounds(
  snapshot: PlatformSettingsSnapshot,
): Readonly<Record<PlatformSettingKey, EffectiveBounds>> {
  const bounds = {} as Record<PlatformSettingKey, EffectiveBounds>;
  for (const key of ALL_PLATFORM_SETTING_KEYS) {
    const definition = PLATFORM_SETTING_DEFINITIONS[key];
    bounds[key] = { min: definition.min, max: definition.max };
  }

  const far = snapshot[PlatformSettingKey.CANCEL_FAR_HOURS];
  const near = snapshot[PlatformSettingKey.CANCEL_NEAR_HOURS];
  const floor = snapshot[PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP];
  const commission = snapshot[PlatformSettingKey.COMMISSION_RATE_BP];

  // The far window must stay strictly outside the near one, or the four-tier
  // cancellation policy collapses into an unreachable middle tier.
  narrowMin(bounds, PlatformSettingKey.CANCEL_FAR_HOURS, near + 1);
  narrowMax(bounds, PlatformSettingKey.CANCEL_NEAR_HOURS, far - 1);

  // Escrow must always be able to cover the commission taken out of it: a
  // floor below the commission rate would let a minimum-deposit booking owe
  // more commission than it holds.
  narrowMin(bounds, PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP, commission);
  narrowMax(bounds, PlatformSettingKey.COMMISSION_RATE_BP, floor);

  return bounds;
}

/**
 * Raise a floor, never past the registered ceiling.
 *
 * The clamp matters: `CANCEL_NEAR_HOURS` may legally be its own maximum of
 * 720, which would demand a far window of 721 that the registry forbids. An
 * unclamped `min` above `max` is an impossible field — nothing can be typed
 * into it — where the honest rendering is a field pinned to its ceiling and a
 * server that still rejects the write.
 */
function narrowMin(
  bounds: Record<PlatformSettingKey, EffectiveBounds>,
  key: PlatformSettingKey,
  candidate: number,
): void {
  const current = bounds[key];
  bounds[key] = {
    min: Math.min(Math.max(current.min, candidate), current.max),
    max: current.max,
  };
}

/** Lower a ceiling, never below the registered floor. Mirror of `narrowMin`. */
function narrowMax(
  bounds: Record<PlatformSettingKey, EffectiveBounds>,
  key: PlatformSettingKey,
  candidate: number,
): void {
  const current = bounds[key];
  bounds[key] = {
    min: current.min,
    max: Math.max(Math.min(current.max, candidate), current.min),
  };
}

/**
 * The keys whose effective bounds depend on another key's value, in the order
 * `assertCoherent` reports them.
 *
 * Order is behaviour, not tidiness. A far/near inversion violates both halves
 * of the pair at once, and the exception has always named `CANCEL_FAR_HOURS`;
 * the same is true of the floor/commission pair and `MIN_DEPOSIT_FLOOR_BP`.
 * Checking in this order keeps the error identical to the one clients have
 * been handling since the settings endpoint shipped.
 */
export const CROSS_KEY_CONSTRAINED_KEYS: readonly PlatformSettingKey[] = [
  PlatformSettingKey.CANCEL_FAR_HOURS,
  PlatformSettingKey.MIN_DEPOSIT_FLOOR_BP,
  PlatformSettingKey.CANCEL_NEAR_HOURS,
  PlatformSettingKey.COMMISSION_RATE_BP,
];
