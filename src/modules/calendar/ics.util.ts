/**
 * RFC 5545 (iCalendar) serialization.
 *
 * Pure and dependency-free so the fiddly parts — escaping, 75-octet line
 * folding, CRLF endings — are unit-testable without a database or an HTTP
 * layer. Every one of those rules is a silent-corruption bug if broken: a
 * calendar client does not report a malformed feed, it just quietly shows
 * nothing, which is indistinguishable from "the provider has no bookings".
 */

export interface IcsAlarm {
  /** Minutes before DTSTART. */
  minutesBefore: number;
  description: string;
}

export interface IcsEvent {
  /** Globally unique and STABLE across regenerations — a changing UID makes
   *  every refresh look like a delete plus an insert. */
  uid: string;
  start: Date;
  end: Date;
  summary: string;
  description?: string;
  location?: string;
  /** Bumped when the event's details change, so clients replace rather than
   *  duplicate. Reservation updates are rare; `0` is fine for most rows. */
  sequence?: number;
  status?: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
  alarms?: IcsAlarm[];
}

export interface IcsCalendar {
  /** Shown as the calendar's name once subscribed. */
  name: string;
  description?: string;
  /** Refresh hint. Honoured by some clients, ignored by others — notably
   *  Google, which refreshes subscribed feeds on its own 8–24h schedule no
   *  matter what this says. Emitted anyway because the clients that do
   *  respect it (Apple, Outlook) benefit. */
  refreshIntervalMinutes?: number;
  events: IcsEvent[];
  /** Injected clock — never `Date.now()` inside domain logic, so output is
   *  deterministic under test. */
  now?: Date;
}

/**
 * Escapes a TEXT value per RFC 5545 §3.3.11.
 *
 * Order matters: backslash must be escaped first, or the backslashes this
 * function itself introduces would be double-escaped on the later passes.
 */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Folds a content line to 75 octets per RFC 5545 §3.1.
 *
 * Counts UTF-8 *bytes*, not characters, and never splits a multi-byte
 * sequence — Persian text is 2 bytes per character, so a naive
 * `slice(0, 75)` would cut a client name in half and produce invalid UTF-8.
 */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;

  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  // Continuation lines start with a space, which itself costs an octet.
  let limit = 75;

  for (const char of line) {
    const charBytes = encoder.encode(char).length;
    if (currentBytes + charBytes > limit) {
      parts.push(current);
      current = '';
      currentBytes = 0;
      limit = 74;
    }
    current += char;
    currentBytes += charBytes;
  }
  if (current !== '') parts.push(current);

  return parts.join('\r\n ');
}

/** UTC timestamp in iCalendar basic format: 20260718T090000Z. */
export function formatIcsDate(date: Date): string {
  return `${date.toISOString().replace(/[-:]/g, '').split('.')[0]}Z`;
}

function line(name: string, value: string): string {
  return foldLine(`${name}:${value}`);
}

function buildAlarm(alarm: IcsAlarm): string[] {
  return [
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    line('DESCRIPTION', escapeText(alarm.description)),
    // Negative duration = before the event.
    `TRIGGER:-PT${alarm.minutesBefore}M`,
    'END:VALARM',
  ];
}

function buildEvent(event: IcsEvent, stamp: Date): string[] {
  const lines: string[] = [
    'BEGIN:VEVENT',
    line('UID', event.uid),
    line('DTSTAMP', formatIcsDate(stamp)),
    line('DTSTART', formatIcsDate(event.start)),
    line('DTEND', formatIcsDate(event.end)),
    line('SUMMARY', escapeText(event.summary)),
    `SEQUENCE:${event.sequence ?? 0}`,
    `STATUS:${event.status ?? 'CONFIRMED'}`,
    // The feed is read-only: a provider editing it in their phone calendar
    // would silently lose the change on the next refresh, so say so.
    'TRANSP:OPAQUE',
  ];

  if (event.description) {
    lines.push(line('DESCRIPTION', escapeText(event.description)));
  }
  if (event.location) {
    lines.push(line('LOCATION', escapeText(event.location)));
  }
  for (const alarm of event.alarms ?? []) {
    lines.push(...buildAlarm(alarm));
  }

  lines.push('END:VEVENT');
  return lines;
}

/**
 * Serializes a full VCALENDAR.
 *
 * All times are emitted as UTC (`Z`) rather than with a VTIMEZONE block:
 * Iran has no DST and a fixed +03:30 offset, so UTC instants are unambiguous
 * and every client renders them in the viewer's local zone correctly. A
 * hand-written VTIMEZONE would add a large, error-prone block for no gain.
 */
export function buildIcs(calendar: IcsCalendar): string {
  const stamp = calendar.now ?? new Date();

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Vaghty//Provider Calendar//FA',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    line('X-WR-CALNAME', escapeText(calendar.name)),
    line('NAME', escapeText(calendar.name)),
  ];

  if (calendar.description) {
    lines.push(line('X-WR-CALDESC', escapeText(calendar.description)));
    lines.push(line('DESCRIPTION', escapeText(calendar.description)));
  }

  if (calendar.refreshIntervalMinutes) {
    const duration = `PT${calendar.refreshIntervalMinutes}M`;
    lines.push(`REFRESH-INTERVAL;VALUE=DURATION:${duration}`);
    lines.push(`X-PUBLISHED-TTL:${duration}`);
  }

  for (const event of calendar.events) {
    lines.push(...buildEvent(event, stamp));
  }

  lines.push('END:VCALENDAR');

  // CRLF is mandatory (§3.1), and a trailing CRLF terminates the last line.
  return `${lines.join('\r\n')}\r\n`;
}
