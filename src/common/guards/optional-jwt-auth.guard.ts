import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * Authenticate if a bearer token is present; carry on anonymously if it is not.
 *
 * ── WHY THIS IS NOT A WEAKER JwtAuthGuard ─────────────────────────────────
 *
 * It never grants access — the routes it guards are public and would answer
 * with no guard at all. All it does is *populate* `request.user` when the
 * caller happens to be signed in, so a public endpoint can personalise its
 * answer to the person asking without offering to answer about anybody else.
 *
 * That distinction is the whole point on `/public/providers/:u/quote`. The
 * plan originally specified a `clientPhone` parameter there and it was
 * correctly refused: a public endpoint that returns a deposit floor varying
 * with a supplied phone number is an oracle for that person's no-show
 * history. A bearer token is not — the only history it can reveal is the
 * holder's own, to the holder, over a connection they already authenticated.
 *
 * ── AN INVALID TOKEN IS ANONYMOUS, NOT A 401 ──────────────────────────────
 *
 * A public route must stay reachable with a stale token in a tab that has
 * been open since yesterday. Rejecting would break browsing for exactly the
 * returning users the app most wants, and there is nothing to protect: the
 * anonymous answer is the one everyone is entitled to.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  /**
   * Passport calls this with whatever verification produced. The base class
   * throws on `err` or a falsy `user`; here both mean "no session", which is
   * a normal, fully-supported state for these routes.
   */
  handleRequest<T = JwtPayload>(_err: unknown, user: T | false): T | undefined {
    return user === false ? undefined : (user ?? undefined);
  }
}
