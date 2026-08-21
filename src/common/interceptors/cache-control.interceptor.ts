import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { Observable } from 'rxjs';

/**
 * Default-deny caching on every API response.
 *
 * WHY THIS EXISTS
 * ---------------
 * The product rests on an invariant stated in both frontends' CLAUDE.md: *no
 * API response is ever cached, because a stale "free" slot means a client pays
 * for an appointment that is already taken.* That invariant lived in exactly
 * one place — the service workers' `NetworkOnly` catch-all — and was not
 * enforced on the wire at all. Verified against the running service: no
 * `Cache-Control`, no `Pragma`, no `Expires` on any JSON route. Only the
 * `/uploads/` static route set one.
 *
 * HTTP permits a shared cache to apply heuristic freshness to a `200 GET` that
 * carries no cache directive. Transparent ISP-level proxies are common on
 * Iranian mobile networks, which turns that permission into two real failure
 * modes:
 *
 *   1. Stale availability → a double booking, with money already captured.
 *   2. A cached authenticated response on a shared proxy → one client's
 *      reservation list, carrying names and (past a status threshold) phone
 *      numbers, served to a different client.
 *
 * `Vary: Authorization` is the specific control against (2): it tells any
 * intermediary that two requests differing only by credential are different
 * resources. `Vary: Accept-Language` stops a Farsi error envelope being served
 * to an English client, since the error envelope is translated per request.
 *
 * This is deliberately global and unconditional. If an endpoint ever genuinely
 * wants to be cached — `/public/verticals`, a taxonomy that changes monthly, is
 * the only plausible candidate — it opts in explicitly with a decorator that
 * overrides the header afterwards. Default-deny, explicit opt-in, never the
 * reverse.
 *
 * Registered before LoggingInterceptor in main.ts. Headers are set on the way
 * IN rather than in a `tap`, so they are present even when the handler throws
 * and AllExceptionsFilter renders the error envelope.
 *
 * See docs/mvp/04-technical-debt-and-hardening.md S4.
 */
@Injectable()
export class CacheControlInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    // Only HTTP has response headers — a future queue/RPC context would not.
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const reply = context.switchToHttp().getResponse<FastifyReply>();

    // `no-store` is the strong form: it also keeps these payloads out of the
    // browser's own disk cache and back/forward cache, which matters for
    // anything behind auth on a shared handset.
    reply.header(
      'Cache-Control',
      'no-store, no-cache, must-revalidate, private',
    );
    // HTTP/1.0 intermediaries predate Cache-Control; still deployed in the wild.
    reply.header('Pragma', 'no-cache');
    reply.header('Expires', '0');
    reply.header('Vary', 'Authorization, Accept-Language');

    return next.handle();
  }
}
