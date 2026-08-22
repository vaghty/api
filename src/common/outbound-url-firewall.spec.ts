import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/**
 * A grep test, in the spirit of `vandar/unit-firewall.spec.ts` — and, like
 * that one, the only kind that catches this particular mistake.
 *
 * ── THE BUG ───────────────────────────────────────────────────────────────
 *
 * This system emits URLs on three different origins:
 *
 *   `app.publicBaseUrl`      this API — gateway callbacks, the .ics feed
 *   `frontend.appOrigin`     the booking site clients open — :5173
 *   `uploads.publicBaseUrl`  where photos are served from
 *
 * All three read `PUBLIC_BASE_URL` or default to localhost, so in development
 * two of them are the same string and picking the wrong one is invisible.
 * It stops being invisible in production, where a link built on the wrong
 * origin 404s — after it has been sent to somebody by SMS.
 *
 * Three sites had it wrong, each producing a well-formed URL that every test
 * asserting shape would happily accept:
 *
 *   - the provider's 0%-commission deeplink, pasted into an Instagram bio
 *   - `payUrl` in the settlement SMS a client is asked to pay through
 *   - `profileUrl` in the "you're approved" SMS to a new provider
 *
 * ── WHY A GREP TEST ───────────────────────────────────────────────────────
 *
 * A behaviour test asserts what the mocked ConfigService was told to return,
 * so it passes whichever key the code asked for. The property that actually
 * matters is *which key was read*, and that is a source-level fact.
 */

const SRC = join(__dirname, '..');

/** Paths whose URLs are for a HUMAN TO OPEN IN A BROWSER on the booking
 *  site. Every one of these must read `frontend.*`, never an API origin. */
const CLIENT_FACING = [
  join(SRC, 'modules', 'attribution'),
  join(SRC, 'modules', 'reservations', 'settlement-request.service.ts'),
];

function sourceFiles(target: string): string[] {
  if (statSync(target).isFile()) return target.endsWith('.ts') ? [target] : [];
  return readdirSync(target).flatMap((name) => {
    const full = join(target, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [full] : [];
  });
}

function readLines(file: string): { line: string; number: number }[] {
  return readFileSync(file, 'utf-8')
    .split('\n')
    .map((line, index) => ({ line, number: index + 1 }));
}

/** A config read, ignoring the comment prose that explains these very rules. */
function configKeyReads(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed.startsWith('*') || trimmed.startsWith('//')) return [];
  return [...line.matchAll(/getOrThrow<string>\(\s*'([^']+)'/g)].map(
    (match) => match[1] as string,
  );
}

describe('outbound URL origin firewall', () => {
  it('finds the sources it is meant to police', () => {
    const files = CLIENT_FACING.flatMap(sourceFiles);
    expect(files.some((f) => f.includes('attribution.controller'))).toBe(true);
    expect(files.some((f) => f.includes('settlement-request.service'))).toBe(
      true,
    );
  });

  it('builds every client-facing URL on the booking site origin', () => {
    const offenders: string[] = [];
    for (const file of CLIENT_FACING.flatMap(sourceFiles)) {
      for (const { line, number } of readLines(file)) {
        for (const key of configKeyReads(line)) {
          if (key.startsWith('frontend.')) continue;
          if (!key.includes('BaseUrl') && !key.includes('Origin')) continue;
          offenders.push(`${file}:${number}: reads '${key}'`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("sends the approved provider to their page on the booking site, not the API", () => {
    const source = readFileSync(
      join(SRC, 'modules', 'admin', 'admin.service.ts'),
      'utf-8',
    );
    // `profileUrl` is the first thing a newly approved provider is told to
    // open. Pinned by name because admin.service.ts legitimately reads other
    // origins for other purposes, so a whole-file rule would be wrong.
    expect(source).toMatch(
      /appOrigin\s*=\s*this\.config\.getOrThrow<string>\(\s*'frontend\.appOrigin'/,
    );
    expect(source).toMatch(/profileUrl:\s*`\$\{appOrigin\}\/\$\{provider\.username\}`/);
  });

  it('points the settlement SMS at the route the customers app actually serves', () => {
    const source = readFileSync(
      join(SRC, 'modules', 'reservations', 'settlement-request.service.ts'),
      'utf-8',
    );
    // The customers app routes `/settle/:id` (app/App.tsx). It has never
    // served `/pay/:id`, which is what this line used to build.
    expect(source).toContain('/settle/${created.id}');
    expect(source).not.toMatch(/payUrl: `\$\{[^}]*\}\/pay\//);
  });

  it('keeps the .ics feed on this API, which is what serves it', () => {
    const source = readFileSync(
      join(SRC, 'modules', 'calendar', 'calendar.service.ts'),
      'utf-8',
    );
    expect(source).toMatch(/getOrThrow<string>\(\s*'app\.publicBaseUrl'\)/);
  });
});
