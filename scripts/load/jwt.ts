import jwt from 'jsonwebtoken';

/** Mirrors src/common/interfaces/jwt-payload.interface.ts — kept as a plain duplicate rather than an import so these scripts stay decoupled from the app's module graph. */
export interface LoadTestJwtPayload {
  sub: string;
  role: 'client' | 'provider' | 'admin';
  phone: string;
}

/** Signs an access token directly with the shared secret — the same shortcut the test harness uses to skip the OTP round trip when a script isn't testing auth itself. */
export function mintAccessToken(secret: string, payload: LoadTestJwtPayload): string {
  return jwt.sign(payload, secret, { expiresIn: '15m' });
}
