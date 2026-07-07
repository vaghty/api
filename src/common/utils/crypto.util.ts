import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Small crypto helpers shared by the auth flow (Phase 5). Two secrets are
 * stored only as peppered hashes — OTP codes and refresh tokens — so that a
 * database leak alone yields nothing replayable: an attacker also needs
 * OTP_PEPPER, which lives only in the app's environment, never in the DB.
 *
 * All randomness comes from node:crypto (CSPRNG). Math.random is never used
 * for anything security-relevant.
 */

/** Reads the boot-validated pepper. Joi guarantees it exists (min 16 chars). */
function pepper(): string {
  const value = process.env.OTP_PEPPER;
  if (!value) {
    // Unreachable if config validation ran; a loud throw beats silently
    // hashing with an empty pepper (which would weaken every stored secret).
    throw new Error('OTP_PEPPER is not set — cannot hash secrets safely.');
  }
  return value;
}

/**
 * sha256(value + OTP_PEPPER) as lowercase hex. Deterministic (same value +
 * pepper → same hash) so a submitted code/token can be looked up by hashing
 * the input and comparing, without ever storing the plaintext.
 */
export function hashWithPepper(value: string): string {
  return createHash('sha256')
    .update(value + pepper())
    .digest('hex');
}

/**
 * Length-safe constant-time string comparison. timingSafeEqual throws on
 * length mismatch and leaks length via that throw, so we short-circuit
 * unequal lengths to false first — the values compared here (hex hashes) are
 * fixed-length anyway, making length a non-secret.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * A numeric OTP of exactly `length` digits, left-padded so codes like "004821"
 * keep full entropy and uniform length. randomInt is rejection-sampled by Node
 * (no modulo bias) across the full [0, 10^length) range.
 */
export function generateOtpCode(length: number): string {
  if (!Number.isInteger(length) || length < 1) {
    throw new Error(
      `generateOtpCode: length must be a positive integer, got ${length}`,
    );
  }
  const max = 10 ** length; // exclusive upper bound
  return randomInt(0, max).toString().padStart(length, '0');
}

/**
 * A high-entropy opaque refresh token (48 bytes → 64 base64url chars). Handed
 * to the client once; only its hashWithPepper() digest is persisted.
 */
export function generateRefreshToken(): string {
  return randomBytes(48).toString('base64url');
}
