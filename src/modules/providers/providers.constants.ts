/**
 * Usernames a provider may never claim, because each is (or could become) a
 * real top-level route segment or a brand/support term — letting a provider
 * grab one would either collide with routing or let them impersonate the
 * platform itself. Checked in ProvidersService.setUsername before the
 * uniqueness check; the unique index remains the real concurrency backstop.
 */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'www',
  'support',
  'uranium',
  'auth',
  'public',
  'payments',
  'health',
  'docs',
  'me',
  'app',
]);
