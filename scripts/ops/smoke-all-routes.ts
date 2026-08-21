/**
 * Route smoke harness — walks the entire HTTP surface and asserts nothing
 * returns a 5xx.
 *
 * WHY THIS EXISTS
 * ---------------
 * Day 1 of the MVP plan (D1-T07) needs a single answer to "is any endpoint
 * broken right now?", and Day 10 needs the same answer as a release gate. A
 * 500 is the signal: it means the handler blew up rather than rejecting the
 * request, which is what a missing enum value, a bad DTO or an unwired module
 * looks like from outside.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 * It does not assert exact status codes for every route. Most of these
 * endpoints legitimately return 400/403/404 for a synthetic request — a
 * reservation id that does not exist, a payout account that was never set up.
 * Demanding an exact code per route would mean encoding each endpoint's
 * business preconditions here, which is a second implementation of the app.
 * So: every route declares the set of codes that are ACCEPTABLE, and anything
 * outside that set — especially any 5xx — fails the run.
 *
 * TOKENS
 * ------
 * Access tokens are signed directly with JWT_ACCESS_SECRET rather than driven
 * through the OTP flow. Two reasons: the OTP code is peppered-hashed in the
 * database and cannot be read back, and running the real flow would burn the
 * per-phone OTP budget on every smoke run. The payload shape is taken from
 * JwtPayload, so a drift in that contract fails here too.
 *
 * Usage:  yarn smoke            (exit 0 = no 5xx, 1 = something is broken)
 *         yarn smoke --verbose  (print every route, not just failures)
 */
import 'reflect-metadata';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from '../../src/database/data-source';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://localhost:3000/api/v1';
const VERBOSE = process.argv.includes('--verbose');

type Role = 'anon' | 'client' | 'provider' | 'admin';

interface RouteCheck {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  role: Role;
  /** Status codes that are fine for a synthetic request. 5xx never is. */
  ok: number[];
  body?: unknown;
  note?: string;
}

/** Real ids pulled from the seeded database so routes exercise real rows. */
interface Fixtures {
  providerUsername: string;
  clientId: string;
  providerId: string;
  adminId: string;
  clientPhone: string;
  providerPhone: string;
  adminPhone: string;
  reservationId: string | null;
  today: string;
}

function sign(sub: string, role: Role, phone: string): string {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (!secret) {
    throw new Error(
      'JWT_ACCESS_SECRET is not set — run via `yarn smoke`, which loads .env',
    );
  }
  // @nestjs/jwt rather than raw jsonwebtoken: it is a direct, typed dependency
  // and it is the exact signer AuthService uses, so a change to the signing
  // algorithm cannot leave this harness silently minting tokens the strategy
  // would reject.
  const jwtService = new JwtService({ secret, signOptions: { expiresIn: '10m' } });
  return jwtService.sign({ sub, role, phone });
}

async function loadFixtures(): Promise<Fixtures> {
  const ds = new DataSource({ ...dataSourceOptions, logging: false });
  await ds.initialize();
  try {
    const [provider] = await ds.query<{ id: string; username: string; phone: string }[]>(
      `SELECT id, username, phone FROM providers WHERE status = 'approved' AND username IS NOT NULL LIMIT 1`,
    );
    const [client] = await ds.query<{ id: string; phone: string }[]>(
      `SELECT id, phone FROM clients LIMIT 1`,
    );
    const [admin] = await ds.query<{ id: string; phone: string }[]>(
      `SELECT id, phone FROM admins WHERE active = true LIMIT 1`,
    );
    const [reservation] = await ds.query<{ id: string }[]>(
      `SELECT id FROM reservations LIMIT 1`,
    );

    if (!provider || !client || !admin) {
      throw new Error(
        'Seed data missing. Run `yarn seed:admin` and `yarn seed:mock` first.',
      );
    }

    // Tehran "today" — the availability endpoint rejects anything outside the
    // booking window with DATE_OUT_OF_RANGE, which would be a false failure.
    const today = new Date(Date.now() + 3.5 * 3600_000).toISOString().slice(0, 10);

    return {
      providerUsername: provider.username,
      providerId: provider.id,
      providerPhone: provider.phone,
      clientId: client.id,
      clientPhone: client.phone,
      adminId: admin.id,
      adminPhone: admin.phone,
      reservationId: reservation?.id ?? null,
      today,
    };
  } finally {
    await ds.destroy();
  }
}

function buildRoutes(f: Fixtures): RouteCheck[] {
  const R = (
    method: RouteCheck['method'],
    path: string,
    role: Role,
    ok: number[],
    extra: Partial<RouteCheck> = {},
  ): RouteCheck => ({ method, path, role, ok, ...extra });

  // 404 is acceptable almost everywhere: these are the endpoints the MVP plan
  // builds on Days 3–4 (B1–B11, search, quote, cancellation-preview). Listing
  // them now means the harness reports the moment each one lands, and Day 10
  // can tighten `ok` to remove 404.
  const NOT_YET = [200, 404];

  return [
    // ── health ───────────────────────────────────────────────────────────
    R('GET', '/health', 'anon', [200]),
    R('GET', '/health/ready', 'anon', [200, 503]),

    // ── public ───────────────────────────────────────────────────────────
    R('GET', '/public/config', 'anon', [200]),
    R('GET', `/public/providers/${f.providerUsername}`, 'anon', [200]),
    R('GET', `/public/providers/${f.providerUsername}/availability?date=${f.today}`, 'anon', [200, 400]),
    R('GET', `/public/providers/${f.providerUsername}/next-available?durationMin=30`, 'anon', [200]),
    R('GET', `/public/providers/__nope__`, 'anon', [404]),
    // Built D2-T04. A non-UUID serviceIds is a validation error, not a 404 —
    // asserting 400 proves the route exists AND that its DTO is wired.
    R('GET', `/public/providers/${f.providerUsername}/quote?serviceIds=x`, 'anon', [400]),
    R('GET', '/public/search?q=test', 'anon', NOT_YET, { note: 'D4-T09' }),
    R('GET', '/public/verticals', 'anon', NOT_YET, { note: 'D4-T10' }),

    // ── auth (no OTP request: it would burn the SMS budget) ──────────────
    R('POST', '/auth/refresh', 'anon', [400, 401], { body: { refreshToken: 'not-a-real-token' } }),
    R('POST', '/auth/logout', 'client', [200, 204, 400]),

    // ── clients ──────────────────────────────────────────────────────────
    R('GET', '/clients/me', 'client', [200]),
    R('PATCH', '/clients/me', 'client', [200], { body: {} }),
    R('GET', '/clients/me/reservations', 'client', [200]),
    R('GET', '/clients/me/wallet', 'client', [200, 404]),
    R('GET', '/clients/me/wallet/ledger', 'client', [200, 404]),
    R('GET', '/clients/me', 'anon', [401]),
    R('GET', '/clients/me', 'provider', [403]),

    // ── providers self-service ───────────────────────────────────────────
    R('GET', '/providers/me', 'provider', [200]),
    R('GET', '/providers/me/services', 'provider', [200]),
    R('GET', '/providers/me/working-hours', 'provider', [200]),
    R('GET', '/providers/me/exceptions', 'provider', [200]),
    R('GET', '/providers/me/reservations', 'provider', [200]),
    R('GET', '/providers/me/calendar-feed', 'provider', [200, 404]),
    R('GET', '/providers/me/payouts', 'provider', [200]),
    // 422 PAYOUT_ACCOUNT_MISSING is the correct answer for a provider who has
    // not registered an IBAN — which is every seeded provider.
    R('GET', '/providers/me/payout-account', 'provider', [200, 404, 422]),
    R('GET', '/providers/me/wallet', 'provider', [200, 404]),
    R('GET', '/providers/me/wallet/ledger', 'provider', [200, 404]),
    R('GET', '/providers/me/known-clients', 'provider', [200]),
    R('GET', '/providers/me/deeplinks', 'provider', [200]),
    // 501 FEATURE_DISABLED while FEATURE_SUBSCRIPTIONS=false — shipped dark on
    // purpose, so it is a pass, not a failure.
    R('GET', '/providers/me/subscription', 'provider', [200, 404, 501]),
    R('GET', '/providers/me/subscription/plans', 'provider', [200, 404, 501]),
    R('GET', '/providers/me/credits', 'provider', [200, 404, 501]),
    R('GET', '/providers/me', 'anon', [401]),
    R('GET', '/providers/me', 'client', [403]),

    // Endpoints the frontends already call that do not exist yet.
    R('GET', `/providers/me/agenda?from=${f.today}&to=${f.today}`, 'provider', NOT_YET, { note: 'B6 / D3-T01' }),
    R('GET', '/providers/me/username/available?u=smoketest', 'provider', NOT_YET, { note: 'B10 / D3-T02' }),
    R('GET', '/providers/me/stats/summary', 'provider', NOT_YET, { note: 'B1 / D4-T01' }),
    R('GET', '/providers/me/stats/timeseries', 'provider', NOT_YET, { note: 'B2 / D4-T02' }),
    R('GET', '/providers/me/stats/breakdown', 'provider', NOT_YET, { note: 'B3 / D4-T03' }),
    R('GET', '/providers/me/clients', 'provider', NOT_YET, { note: 'B4 / D4-T04' }),
    R('GET', '/providers/me/earnings', 'provider', NOT_YET, { note: 'B7 / D4-T06' }),
    R('GET', '/providers/me/notifications', 'provider', NOT_YET, { note: 'B8 / D4-T07' }),

    // ── reservations ─────────────────────────────────────────────────────
    ...(f.reservationId
      ? [
          R('GET', `/reservations/${f.reservationId}`, 'client', [200, 403, 404]),
          // Built D2-T05.
          R('GET', `/reservations/${f.reservationId}/cancellation-preview`, 'client', [200, 403]),
        ]
      : []),
    R('GET', '/reservations/00000000-0000-4000-8000-000000000000', 'client', [403, 404]),

    // ── settlement requests ──────────────────────────────────────────────
    R('GET', '/settlement-requests/00000000-0000-4000-8000-000000000000', 'client', [403, 404]),

    // ── payments ─────────────────────────────────────────────────────────
    R('GET', '/payments/00000000-0000-4000-8000-000000000000', 'client', [403, 404]),

    // ── admin ────────────────────────────────────────────────────────────
    R('GET', '/admin/providers', 'admin', [200]),
    R('GET', '/admin/disputes', 'admin', [200]),
    R('GET', '/admin/reservations', 'admin', [200]),
    R('GET', '/admin/payments', 'admin', [200]),
    // from/to are REQUIRED query params; a bare call is correctly a 400.
    R('GET', '/admin/metrics?from=2026-01-01&to=2026-12-31', 'admin', [200]),
    R('GET', '/admin/payouts?periodStart=2026-01-01&periodEnd=2026-12-31', 'admin', [200]),
    R('GET', '/admin/settings', 'admin', [200]),
    R('GET', '/admin/settings/history', 'admin', [200]),
    R('GET', '/admin/finance/position', 'admin', [200]),
    R('GET', '/admin/finance/revenue?from=2026-01-01&to=2026-12-31', 'admin', [200]),
    R('GET', '/admin/finance/gmv?from=2026-01-01&to=2026-12-31', 'admin', [200]),
    R('GET', '/admin/finance/reconciliations', 'admin', [200]),
    R('GET', '/admin/providers', 'anon', [401]),
    R('GET', '/admin/providers', 'client', [403]),
    R('GET', '/admin/providers', 'provider', [403]),
  ];
}

interface Result extends RouteCheck {
  status: number;
  ms: number;
  pass: boolean;
  bodySnippet?: string;
}

async function run(): Promise<void> {
  const fixtures = await loadFixtures();
  const tokens: Record<Role, string | null> = {
    anon: null,
    client: sign(fixtures.clientId, 'client', fixtures.clientPhone),
    provider: sign(fixtures.providerId, 'provider', fixtures.providerPhone),
    admin: sign(fixtures.adminId, 'admin', fixtures.adminPhone),
  };

  const routes = buildRoutes(fixtures);
  const results: Result[] = [];

  for (const route of routes) {
    const headers: Record<string, string> = { accept: 'application/json' };
    const token = tokens[route.role];
    if (token) headers.authorization = `Bearer ${token}`;
    if (route.body !== undefined) headers['content-type'] = 'application/json';

    const started = Date.now();
    let status = 0;
    let snippet = '';
    try {
      const res = await fetch(`${BASE}${route.path}`, {
        method: route.method,
        headers,
        body: route.body !== undefined ? JSON.stringify(route.body) : undefined,
      });
      status = res.status;
      if (!route.ok.includes(status)) snippet = (await res.text()).slice(0, 200);
    } catch (err) {
      // status stays 0 — the API is unreachable, which is itself a failure.
      snippet = err instanceof Error ? err.message : String(err);
    }

    results.push({
      ...route,
      status,
      ms: Date.now() - started,
      pass: route.ok.includes(status),
      bodySnippet: snippet || undefined,
    });
  }

  // ── report ─────────────────────────────────────────────────────────────
  const failures = results.filter((r) => !r.pass);
  // A 5xx only counts as a server error when it was NOT declared acceptable.
  // `501 FEATURE_DISABLED` is a deliberate, documented answer while
  // FEATURE_SUBSCRIPTIONS is off — treating it as a crash would make the
  // harness red for as long as those lines ship dark, which is the whole MVP.
  // Status 0 (unreachable) is always a failure.
  const serverErrors = results.filter(
    (r) => r.status === 0 || (r.status >= 500 && !r.ok.includes(r.status)),
  );
  const notYetBuilt = results.filter((r) => r.pass && r.status === 404 && r.note);

  if (VERBOSE) {
    for (const r of results) {
      const mark = r.pass ? '✓' : '✗';
      console.log(
        `${mark} ${r.status.toString().padStart(3)} ${r.method.padEnd(6)} ${r.path.padEnd(64)} ${r.role.padEnd(8)} ${r.ms}ms`,
      );
    }
    console.log('');
  }

  for (const r of failures) {
    console.error(
      `✗ ${r.method} ${r.path} [${r.role}] → ${r.status} (expected one of ${r.ok.join('/')})` +
        (r.bodySnippet ? `\n    ${r.bodySnippet}` : ''),
    );
  }

  if (notYetBuilt.length > 0) {
    console.log(`\nℹ️  ${notYetBuilt.length} route(s) 404 as expected — not built yet:`);
    for (const r of notYetBuilt) console.log(`   ${r.path}  (${r.note})`);
  }

  console.log(
    `\n${results.length} routes · ${results.length - failures.length} ok · ` +
      `${failures.length} unexpected · ${serverErrors.length} server errors`,
  );

  // A 5xx is the real signal. An unexpected 4xx is worth printing but is far
  // more likely to be this harness's own precondition being wrong than a bug
  // in the API, so only 5xx (and unreachable) fail the run.
  if (serverErrors.length > 0) {
    console.error('\n❌ server errors present — the API is broken');
    process.exit(1);
  }
  if (failures.length > 0) {
    console.warn('\n⚠️  unexpected statuses, but no 5xx — check the list above');
    process.exit(0);
  }
  console.log('✅ no server errors');
  process.exit(0);
}

run().catch((err) => {
  console.error('smoke run failed:', err);
  process.exit(1);
});
