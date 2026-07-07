import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * The passport-jwt strategy the pre-existing `JwtAuthGuard`
 * (`AuthGuard('jwt')`) delegates to. Without a registered strategy under the
 * 'jwt' name the guard has nothing to run, so authentication silently fails —
 * this class is what actually makes every @UseGuards(JwtAuthGuard) route work.
 *
 * Signature/expiry are verified by passport BEFORE validate() is ever called
 * (using secretOrKey + ignoreExpiration:false). A tampered or expired token
 * therefore never reaches validate(): the guard rejects it and
 * AllExceptionsFilter renders the 401 UNAUTHORIZED envelope. validate() is
 * reached only for structurally-valid tokens, so it just returns the typed
 * payload that becomes request.user.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService) {
    super({
      // Bearer token in the Authorization header — the only accepted transport.
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      // Never accept an expired access token; refresh is a separate flow.
      ignoreExpiration: false,
      // Same secret JwtModule signs access tokens with (app.module.ts).
      secretOrKey: config.getOrThrow<string>('jwt.accessSecret'),
    });
  }

  /**
   * Passport passes the already-verified claims here. We trust the signed
   * payload's shape (we minted it) and hand it straight to request.user; no
   * DB round-trip on every request — authorization specifics are enforced
   * downstream by RolesGuard/OwnershipGuard.
   */
  validate(payload: JwtPayload): JwtPayload {
    return { sub: payload.sub, role: payload.role, phone: payload.phone };
  }
}
