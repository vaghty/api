import { DomainException } from '../exceptions/domain.exception';

/**
 * Iranian phone-number normalization. Every phone entering the system is
 * funnelled through normalizeIranPhone() so the rest of the app only ever
 * stores/compares one canonical E.164 form (+989XXXXXXXXX) — the unique index
 * on clients.phone / providers.phone depends on that canonicalization holding.
 *
 * Real users paste numbers in every shape imaginable (leading 0, 0098, +98,
 * bare, with spaces/dashes) and frequently in Persian or Arabic-Indic digits,
 * so tolerance on input is a correctness requirement, not a nicety.
 */

// Persian (۰-۹, U+06F0..U+06F9) and Arabic-Indic (٠-٩, U+0660..U+0669) digits
// map onto ASCII 0-9 by their offset from the block start.
const PERSIAN_ZERO = 0x06f0;
const ARABIC_ZERO = 0x0660;

/** Rewrites any Persian/Arabic-Indic digit to its ASCII equivalent. */
function toAsciiDigits(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.codePointAt(0) as number;
    if (code >= PERSIAN_ZERO && code <= PERSIAN_ZERO + 9) {
      out += String.fromCharCode(48 + (code - PERSIAN_ZERO));
    } else if (code >= ARABIC_ZERO && code <= ARABIC_ZERO + 9) {
      out += String.fromCharCode(48 + (code - ARABIC_ZERO));
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Normalize any accepted Iranian-mobile form to E.164 (+989XXXXXXXXX).
 * Accepts 09XXXXXXXXX, 9XXXXXXXXX, 989XXXXXXXXX, +989XXXXXXXXX, 00989XXXXXXXXX,
 * with spaces/dashes and Persian/Arabic digits tolerated. Anything that is not
 * a plausible Iranian mobile throws a VALIDATION_ERROR DomainException so the
 * caller returns the standard translated envelope, never a raw 500.
 */
export function normalizeIranPhone(input: string): string {
  if (typeof input !== 'string') {
    throw new DomainException('VALIDATION_ERROR');
  }

  // 1) Persian/Arabic → ASCII digits, 2) strip spaces, dashes, parentheses,
  // dots — everything that is visual separator, not signal.
  const digitsOnly = toAsciiDigits(input)
    .replace(/[\s\-().]/g, '')
    .replace(/^\+/, '00'); // fold a leading + into the 00 international prefix

  // Peel the country code / trunk prefix down to the 10-digit national number.
  let national: string | null = null;
  if (/^00989\d{9}$/.test(digitsOnly)) {
    national = digitsOnly.slice(4); // drop 0098
  } else if (/^989\d{9}$/.test(digitsOnly)) {
    national = digitsOnly.slice(2); // drop 98
  } else if (/^09\d{9}$/.test(digitsOnly)) {
    national = digitsOnly.slice(1); // drop leading trunk 0
  } else if (/^9\d{9}$/.test(digitsOnly)) {
    national = digitsOnly; // already the bare national number
  }

  // Iranian mobile national numbers are exactly 10 digits starting with 9.
  if (national === null || !/^9\d{9}$/.test(national)) {
    throw new DomainException('VALIDATION_ERROR');
  }

  return `+98${national}`;
}

/**
 * A PARTIAL Iranian mobile → the E.164 prefix it would be stored under, or
 * null when the input is not phone-shaped.
 *
 * `normalizeIranPhone` above is for a whole number and rightly throws on
 * anything shorter. Search is the case it cannot serve: every phone in the
 * database is E.164 (`+989981078085`), and an Iranian operator types what an
 * Iranian writes — `09981078085`, or the first few digits of it. A raw prefix
 * match on the stored form therefore returns nothing for the input a human
 * actually gives, and an empty result reads as «no such payment» rather than
 * «wrong format». Silence is the worst possible answer here: the operator is
 * on the phone with someone whose money is in question.
 *
 * Returns null rather than throwing. A caller searching a mixed-format box
 * (phone, or a gateway reference, or a reservation id) needs "this is not a
 * phone" as an answer, not as an exception.
 *
 * The one genuine ambiguity — `989…`, which could be a country code plus a
 * national number, or a national number that itself begins `989` — is
 * resolved the same way normalizeIranPhone resolves it, country code first.
 * Differing from the canonical normalizer would be worse than the ambiguity:
 * two functions disagreeing about what a number means is how a search stops
 * finding the row somebody else just wrote.
 */
export function toIranPhoneSearchPrefix(input: string): string | null {
  const digitsOnly = toAsciiDigits(input)
    .replace(/[\s\-().]/g, '')
    .replace(/^\+/, '00');

  if (!/^\d+$/.test(digitsOnly)) return null;

  let national: string;
  if (digitsOnly.startsWith('0098')) national = digitsOnly.slice(4);
  else if (digitsOnly.startsWith('989')) national = digitsOnly.slice(2);
  else if (digitsOnly.startsWith('09')) national = digitsOnly.slice(1);
  else national = digitsOnly;

  // A national mobile number is ten digits starting with 9. A prefix of one
  // is a leading slice of that, so anything longer, or not starting with 9,
  // is not a phone at all — including the empty string left behind by an
  // input that was nothing but a country code.
  if (!/^9\d{0,9}$/.test(national)) return null;

  return `+98${national}`;
}

/**
 * E.164 (+989XXXXXXXXX) → local 09XXXXXXXXX. Used ONLY inside SMS adapters
 * (e.g. Kavenegar expects the local 0-prefixed form); the system of record
 * everywhere else stays E.164.
 */
export function toLocalIranFormat(e164: string): string {
  if (!/^\+989\d{9}$/.test(e164)) {
    // Callers pass values already normalized by normalizeIranPhone(); a
    // mismatch here is a programming error, not user input.
    throw new DomainException('VALIDATION_ERROR');
  }
  return `0${e164.slice(3)}`;
}

/**
 * Masks a phone number for logs (docs/roadmap.md §G: "phones logged as
 * +98…last4"). Accepts either E.164 or local Iranian format — real SMS
 * adapter code paths pass whichever form they already hold; both end in the
 * same last-4-digit format regardless of input shape. Not a validator: a
 * malformed/foreign number is masked as best-effort rather than thrown, since
 * this only ever runs on the logging side path, never a value that reaches
 * the network.
 */
export function maskPhoneForLog(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const last4 = digits.slice(-4);
  return `+98…${last4}`;
}
