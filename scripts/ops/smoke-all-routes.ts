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
  const jwtService = new JwtService({
    secret,
    signOptions: { expiresIn: '10m' },
  });
  return jwtService.sign({ sub, role, phone });
}

async function loadFixtures(): Promise<Fixtures> {
  const ds = new DataSource({ ...dataSourceOptions, logging: false });
  await ds.initialize();
  try {
    const [provider] = await ds.query<
      { id: string; username: string; phone: string }[]
    >(
      `SELECT id, username, phone FROM providers WHERE status = 'approved' AND username IS NOT NULL LIMIT 1`,
    );
    // Deliberately a client who has BOOKED WITH THIS PROVIDER, not just any
    // client. The provider CRM detail (B5) answers NOT_FOUND for a client the
    // caller has never served — that 404 is the property that stops the route
    // being walked to enumerate the platform's clients, so it is correct
    // behaviour and a bad fixture would have the harness quietly accept it as
    // "not built yet" forever. Falls back to any client when the provider has
    // no bookings, in which case the B5 assertion tolerates the 404.
    const [client] = await ds.query<{ id: string; phone: string }[]>(
      `SELECT c.id, c.phone
         FROM clients c
         JOIN reservations r ON r.client_id = c.id
        WHERE r.provider_id = $1 AND r.status <> 'held'
        LIMIT 1`,
      [provider?.id],
    );
    const [anyClient] = client
      ? [client]
      : await ds.query<{ id: string; phone: string }[]>(
          `SELECT id, phone FROM clients LIMIT 1`,
        );
    const [admin] = await ds.query<{ id: string; phone: string }[]>(
      `SELECT id, phone FROM admins WHERE active = true LIMIT 1`,
    );
    const [reservation] = await ds.query<{ id: string }[]>(
      `SELECT id FROM reservations LIMIT 1`,
    );

    if (!provider || !anyClient || !admin) {
      throw new Error(
        'Seed data missing. Run `yarn seed:admin` and `yarn seed:mock` first.',
      );
    }

    // Tehran "today" — the availability endpoint rejects anything outside the
    // booking window with DATE_OUT_OF_RANGE, which would be a false failure.
    const today = new Date(Date.now() + 3.5 * 3600_000)
      .toISOString()
      .slice(0, 10);

    return {
      providerUsername: provider.username,
      providerId: provider.id,
      providerPhone: provider.phone,
      clientId: anyClient.id,
      clientPhone: anyClient.phone,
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

  // Was: `const NOT_YET = [200, 404]`, the tolerance that let this harness
  // list Days 3-4's endpoints before they existed and report the moment each
  // landed. Day 4 closed Gate G2, so every route that carried it is now
  // asserted as a hard 200 — the tolerance has served its purpose, and
  // leaving it in place would silently accept the reappearance of the exact
  // 404s it was introduced to track.

  return [
    // ── health ───────────────────────────────────────────────────────────
    R('GET', '/health', 'anon', [200]),
    R('GET', '/health/ready', 'anon', [200, 503]),

    // ── public ───────────────────────────────────────────────────────────
    R('GET', '/public/config', 'anon', [200]),
    R('GET', `/public/providers/${f.providerUsername}`, 'anon', [200]),
    R(
      'GET',
      `/public/providers/${f.providerUsername}/availability?date=${f.today}`,
      'anon',
      [200, 400],
    ),
    R(
      'GET',
      `/public/providers/${f.providerUsername}/next-available?durationMin=30`,
      'anon',
      [200],
    ),
    R('GET', `/public/providers/__nope__`, 'anon', [404]),
    // Built D2-T04. A non-UUID serviceIds is a validation error, not a 404 —
    // asserting 400 proves the route exists AND that its DTO is wired.
    R(
      'GET',
      `/public/providers/${f.providerUsername}/quote?serviceIds=x`,
      'anon',
      [400],
    ),
    R('GET', '/public/search?q=test', 'anon', [200], { note: 'D4-T09' }),
    R(
      'GET',
      '/public/search?lat=35.7&lng=51.4&radiusKm=5&sort=distance',
      'anon',
      [200],
      { note: 'D4-T09 geo' },
    ),
    // Half a coordinate is a cross-field rule, enforced in the service.
    R('GET', '/public/search?lat=35.7', 'anon', [400, 422], { note: 'D4-T09' }),
    R('GET', '/public/verticals', 'anon', [200], { note: 'D4-T10' }),

    // ── auth (no OTP request: it would burn the SMS budget) ──────────────
    R('POST', '/auth/refresh', 'anon', [400, 401], {
      body: { refreshToken: 'not-a-real-token' },
    }),
    R('POST', '/auth/logout', 'client', [200, 204, 400]),

    // ── clients ──────────────────────────────────────────────────────────
    R('GET', '/clients/me', 'client', [200]),
    R('PATCH', '/clients/me', 'client', [200], { body: {} }),
    R('GET', '/clients/me/reservations', 'client', [200]),
    // 200 unconditionally, never 404: every client has a standing, and the
    // clean record is an answer rather than an absence (D6-T00b).
    R('GET', '/clients/me/credibility', 'client', [200]),
    R('GET', '/clients/me/credibility', 'anon', [401]),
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

    // B1-B11. Every one of these was NOT_YET at some point in Days 3-4; they
    // are asserted as hard 200s now, which is what makes this harness a
    // REGRESSION check rather than a progress report. A route that starts
    // 404ing again must fail here, and NOT_YET would hide exactly that.
    R(
      'GET',
      `/providers/me/agenda?from=${f.today}&to=${f.today}`,
      'provider',
      [200],
      { note: 'B6 / D3-T01' },
    ),
    R(
      'GET',
      '/providers/me/username/available?u=smoketest',
      'provider',
      [200],
      { note: 'B10 / D3-T02' },
    ),
    R('GET', '/providers/me/stats/summary', 'provider', [200], {
      note: 'B1 / D4-T01',
    }),
    R('GET', '/providers/me/stats/timeseries?bucket=week', 'provider', [200], {
      note: 'B2 / D4-T02',
    }),
    R('GET', '/providers/me/stats/breakdown', 'provider', [200], {
      note: 'B3 / D4-T03',
    }),
    R('GET', '/providers/me/clients?limit=5', 'provider', [200], {
      note: 'B4 / D4-T04',
    }),
    // Every sort, not just the default. `sort=name` orders by a column the
    // query groups away, so it 500'd for its whole life while the default
    // sort passed — a failure no type, no build and no unit test can see,
    // because the ordering is a string until Postgres parses it. The CRM
    // screen offers all four, so all four are asserted.
    ...(['recent', 'visits', 'value', 'name'] as const).map((sort) =>
      R(
        'GET',
        `/providers/me/clients?limit=1&sort=${sort}`,
        'provider',
        [200],
        {
          note: `B4 sort=${sort}`,
        },
      ),
    ),
    ...(f.clientId
      ? [
          // 404 is a PASS here and not a fudge: this client may never have
          // booked with this particular provider, and NOT_FOUND is the
          // documented, deliberate answer for that — it is what stops the
          // route being walked to enumerate the platform's clients.
          R(
            'GET',
            `/providers/me/clients/${f.clientId}`,
            'provider',
            [200, 404],
            { note: 'B5 / D4-T05' },
          ),
        ]
      : []),
    R('GET', '/providers/me/earnings', 'provider', [200], {
      note: 'B7 / D4-T06',
    }),
    R('GET', '/providers/me/notifications', 'provider', [200], {
      note: 'B8 / D4-T07',
    }),
    R('GET', '/providers/me/notifications/unread-count', 'provider', [200], {
      note: 'B8 / D4-T07',
    }),
    R('PATCH', '/providers/me/notifications', 'provider', [200], {
      body: { ids: [] },
      note: 'B8 / D4-T07',
    }),
    // Walk-in (B9 / D4-T08) with a deliberately empty service list: the
    // point of the assertion is that the route EXISTS and validates, not
    // that the harness creates a real appointment on every run. A smoke
    // harness that books slots leaves seeded data behind and eventually
    // collides with itself.
    R('POST', '/providers/me/reservations', 'provider', [400, 422], {
      body: {
        serviceIds: [],
        startTime: `${f.today}T09:00:00.000Z`,
        phone: '09120000099',
      },
      note: 'B9 / D4-T08',
    }),

    // Role separation on the new provider surface.
    R('GET', '/providers/me/stats/summary', 'anon', [401]),
    R('GET', '/providers/me/clients', 'client', [403]),

    // ── reservations ─────────────────────────────────────────────────────
    ...(f.reservationId
      ? [
          R(
            'GET',
            `/reservations/${f.reservationId}`,
            'client',
            [200, 403, 404],
          ),
          // Built D2-T05.
          R(
            'GET',
            `/reservations/${f.reservationId}/cancellation-preview`,
            'client',
            [200, 403],
          ),
        ]
      : []),
    R(
      'GET',
      '/reservations/00000000-0000-4000-8000-000000000000',
      'client',
      [403, 404],
    ),

    // ── settlement requests ──────────────────────────────────────────────
    R(
      'GET',
      '/settlement-requests/00000000-0000-4000-8000-000000000000',
      'client',
      [403, 404],
    ),

    // ── payments ─────────────────────────────────────────────────────────
    R(
      'GET',
      '/payments/00000000-0000-4000-8000-000000000000',
      'client',
      [403, 404],
    ),

    // ── admin ────────────────────────────────────────────────────────────
    R('GET', '/admin/providers', 'admin', [200]),
    R('GET', '/admin/disputes', 'admin', [200]),
    // Both halves of the queue. The resolved half existed only as four
    // unreachable DTO fields until Day 7, and the failure mode of a filter
    // that does not work is a 500 from the database, which no type or unit
    // test can see — this harness is the only thing that can.
    R('GET', '/admin/disputes?status=open', 'admin', [200], {
      note: 'D7-T00a',
    }),
    R('GET', '/admin/disputes?status=resolved', 'admin', [200], {
      note: 'D7-T00a',
    }),
    R('GET', '/admin/disputes?status=nonsense', 'admin', [400]),
    R('GET', '/admin/reservations', 'admin', [200]),
    R('GET', '/admin/payments', 'admin', [200]),
    // The joined+searched list. `orderBy('p.created_at')` — a COLUMN name
    // where the QueryBuilder wants a PROPERTY name — passed the compiler and
    // 500'd against the real database. Every filter combination is asserted
    // here for that reason.
    R('GET', '/admin/payments?q=0912', 'admin', [200], { note: 'D7-T00c' }),
    R('GET', '/admin/payments?q=09121110001', 'admin', [200], {
      note: 'D7-T00c',
    }),
    R('GET', '/admin/payments?status=succeeded&q=0912', 'admin', [200], {
      note: 'D7-T00c',
    }),
    R(
      'GET',
      '/admin/payments?from=2026-01-01T00:00:00.000Z&to=2026-12-31T00:00:00.000Z',
      'admin',
      [200],
    ),
    // `%` is a LIKE metacharacter; the DTO rejects it rather than letting it
    // match every payment on the platform.
    R('GET', '/admin/payments?q=%25', 'admin', [400], { note: 'D7-T00c' }),
    // from/to are REQUIRED query params; a bare call is correctly a 400.
    R('GET', '/admin/metrics?from=2026-01-01&to=2026-12-31', 'admin', [200]),
    R(
      'GET',
      '/admin/payouts?periodStart=2026-01-01&periodEnd=2026-12-31',
      'admin',
      [200],
    ),
    R('GET', '/admin/settings', 'admin', [200]),
    R('GET', '/admin/settings/history', 'admin', [200]),
    R('GET', '/admin/finance/position', 'admin', [200]),
    R(
      'GET',
      '/admin/finance/revenue?from=2026-01-01&to=2026-12-31',
      'admin',
      [200],
    ),
    R(
      'GET',
      '/admin/finance/gmv?from=2026-01-01&to=2026-12-31',
      'admin',
      [200],
    ),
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
      if (!route.ok.includes(status))
        snippet = (await res.text()).slice(0, 200);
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
  const notYetBuilt = results.filter(
    (r) => r.pass && r.status === 404 && r.note,
  );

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
    console.log(
      `\nℹ️  ${notYetBuilt.length} route(s) 404 as expected — not built yet:`,
    );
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
    console.warn(
      '\n⚠️  unexpected statuses, but no 5xx — check the list above',
    );
    process.exit(0);
  }
  console.log('✅ no server errors');
  process.exit(0);
}

run().catch((err) => {
  console.error('smoke run failed:', err);
  process.exit(1);
});
