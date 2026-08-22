/**
 * The public-URL slug grammar: exactly `[a-z0-9_]`, 3-30 characters.
 *
 * Exported as one constant because two places need it and they must not
 * disagree — SetUsernameDto validates the shape of a write, and
 * ProvidersService.checkUsernameAvailability (B10) previews the same answer
 * before the write. A second copy of this regex would drift the first time
 * somebody widens the grammar, and the failure mode is the worst kind: the
 * onboarding field says "available" and the save then rejects it.
 *
 * Deliberately not global (`/g`): a global regex carries lastIndex between
 * calls, so a shared one would return alternating answers for the same input.
 */
export const USERNAME_PATTERN = /^[a-z0-9_]{3,30}$/;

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
  'vaghty',
  'auth',
  'public',
  'payments',
  'health',
  'docs',
  'me',
  'app',
]);

/**
 * The widest date range GET /providers/me/agenda will answer, inclusive.
 *
 * The endpoint is unpaginated on purpose — a truncated calendar is worse than
 * a slow one, because nothing tells anybody it happened — so something else
 * has to bound the result set, and the range length is the honest place for
 * it. 62 days is two full months, which is the widest thing any calendar UI
 * in either app asks for (a month view plus its leading/trailing partial
 * weeks), with room to spare.
 */
export const AGENDA_MAX_RANGE_DAYS = 62;
