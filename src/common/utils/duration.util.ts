/**
 * Parses the short duration strings used in config (e.g. JWT_REFRESH_TTL='30d')
 * into milliseconds. Kept as its own pure helper because refresh-token expiry
 * is computed by us (opaque tokens carry no self-describing `exp` claim the way
 * a signed JWT does), so we need the literal millisecond span to stamp
 * `expiresAt` on the row. Reusable anywhere a "N{s|m|h|d}" span must become a
 * concrete number (e.g. Phase 10 reminder offsets).
 */

const UNIT_TO_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/**
 * '45s' | '15m' | '2h' | '30d' → milliseconds. Throws on any other shape rather
 * than silently returning 0 — a mistyped TTL must fail loudly at first use, not
 * quietly mint tokens that expire immediately.
 */
export function parseDurationToMs(input: string): number {
  const match = /^(\d+)([smhd])$/.exec(input.trim());
  if (!match) {
    throw new Error(
      `parseDurationToMs: unsupported duration "${input}" (expected e.g. "30d", "15m").`,
    );
  }
  const amount = Number(match[1]);
  return amount * UNIT_TO_MS[match[2]];
}
