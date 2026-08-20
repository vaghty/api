import {
  buildIcs,
  escapeText,
  foldLine,
  formatIcsDate,
  type IcsEvent,
} from './ics.util';

const NOW = new Date('2026-07-18T06:00:00.000Z');

function event(overrides: Partial<IcsEvent> = {}): IcsEvent {
  return {
    uid: 'res-1@vaghty.com',
    start: new Date('2026-07-20T09:00:00.000Z'),
    end: new Date('2026-07-20T09:30:00.000Z'),
    summary: 'Reza',
    ...overrides,
  };
}

describe('escapeText', () => {
  it('escapes backslashes first so later passes are not double-escaped', () => {
    expect(escapeText('a\\b')).toBe('a\\\\b');
  });

  it('escapes semicolons and commas, which are field separators', () => {
    expect(escapeText('cut; wash, dry')).toBe('cut\\; wash\\, dry');
  });

  it('collapses every newline flavour to the literal \\n sequence', () => {
    expect(escapeText('a\nb')).toBe('a\\nb');
    expect(escapeText('a\r\nb')).toBe('a\\nb');
    expect(escapeText('a\rb')).toBe('a\\nb');
  });

  it('leaves Persian text alone', () => {
    expect(escapeText('اصلاح مو')).toBe('اصلاح مو');
  });

  it('does not double-escape an already-escaped-looking input', () => {
    // A literal backslash-n in the source is two characters and must survive
    // as an escaped backslash followed by n.
    expect(escapeText('a\\nb')).toBe('a\\\\nb');
  });
});

describe('foldLine', () => {
  it('leaves a short line untouched', () => {
    expect(foldLine('SUMMARY:Reza')).toBe('SUMMARY:Reza');
  });

  it('folds at 75 octets with a leading space on continuations', () => {
    const folded = foldLine(`SUMMARY:${'a'.repeat(100)}`);
    expect(folded).toContain('\r\n ');
    const [first] = folded.split('\r\n');
    expect(new TextEncoder().encode(first ?? '').length).toBeLessThanOrEqual(
      75,
    );
  });

  it('counts UTF-8 bytes, not characters', () => {
    // Persian is 2 bytes per character, so 50 characters is 100 octets and
    // must fold even though the string is well under 75 characters long.
    const folded = foldLine(`SUMMARY:${'م'.repeat(50)}`);
    expect(folded).toContain('\r\n ');
  });

  it('never splits a multi-byte character across a fold', () => {
    const folded = foldLine(`SUMMARY:${'م'.repeat(60)}`);
    // Re-joining must reproduce the original characters exactly; a split
    // sequence would surface as a replacement character.
    const rejoined = folded.split('\r\n ').join('');
    expect(rejoined).toBe(`SUMMARY:${'م'.repeat(60)}`);
    expect(rejoined).not.toContain('�');
  });

  it('keeps every continuation line within the octet limit too', () => {
    const folded = foldLine(`DESCRIPTION:${'ب'.repeat(200)}`);
    for (const part of folded.split('\r\n')) {
      expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(75);
    }
  });
});

describe('formatIcsDate', () => {
  it('emits basic-format UTC', () => {
    expect(formatIcsDate(new Date('2026-07-20T09:00:00.000Z'))).toBe(
      '20260720T090000Z',
    );
  });

  it('drops milliseconds, which the format does not allow', () => {
    expect(formatIcsDate(new Date('2026-07-20T09:00:00.456Z'))).toBe(
      '20260720T090000Z',
    );
  });
});

describe('buildIcs', () => {
  it('wraps events in a VCALENDAR envelope', () => {
    const ics = buildIcs({ name: 'وقتی', events: [event()], now: NOW });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.trimEnd().endsWith('END:VCALENDAR')).toBe(true);
    expect(ics).toContain('VERSION:2.0');
  });

  it('uses CRLF line endings throughout, as the spec requires', () => {
    const ics = buildIcs({ name: 'وقتی', events: [event()], now: NOW });
    // Every LF must be preceded by a CR.
    expect(/[^\r]\n/.test(ics)).toBe(false);
  });

  it('terminates the final line', () => {
    const ics = buildIcs({ name: 'وقتی', events: [event()], now: NOW });
    expect(ics.endsWith('\r\n')).toBe(true);
  });

  it('is valid with no events at all — an empty calendar, not an error', () => {
    const ics = buildIcs({ name: 'وقتی', events: [], now: NOW });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).not.toContain('BEGIN:VEVENT');
  });

  it('emits one VEVENT per booking', () => {
    const ics = buildIcs({
      name: 'وقتی',
      events: [event(), event({ uid: 'res-2@vaghty.com' })],
      now: NOW,
    });
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });

  it('carries the stable UID so a refresh updates rather than duplicates', () => {
    const ics = buildIcs({ name: 'وقتی', events: [event()], now: NOW });
    expect(ics).toContain('UID:res-1@vaghty.com');
  });

  it('emits DTSTART and DTEND in UTC', () => {
    const ics = buildIcs({ name: 'وقتی', events: [event()], now: NOW });
    expect(ics).toContain('DTSTART:20260720T090000Z');
    expect(ics).toContain('DTEND:20260720T093000Z');
  });

  it('defaults status to CONFIRMED and sequence to 0', () => {
    const ics = buildIcs({ name: 'وقتی', events: [event()], now: NOW });
    expect(ics).toContain('STATUS:CONFIRMED');
    expect(ics).toContain('SEQUENCE:0');
  });

  it('emits a cancelled event so subscribers remove it', () => {
    const ics = buildIcs({
      name: 'وقتی',
      events: [event({ status: 'CANCELLED' })],
      now: NOW,
    });
    expect(ics).toContain('STATUS:CANCELLED');
  });

  it('escapes text fields rather than emitting raw separators', () => {
    const ics = buildIcs({
      name: 'وقتی',
      events: [event({ summary: 'Reza; cut, wash' })],
      now: NOW,
    });
    expect(ics).toContain('SUMMARY:Reza\\; cut\\, wash');
  });

  it('emits an alarm as a negative-duration trigger', () => {
    const ics = buildIcs({
      name: 'وقتی',
      events: [
        event({ alarms: [{ minutesBefore: 120, description: 'یادآوری' }] }),
      ],
      now: NOW,
    });
    expect(ics).toContain('BEGIN:VALARM');
    expect(ics).toContain('TRIGGER:-PT120M');
    expect(ics).toContain('ACTION:DISPLAY');
  });

  it('emits a refresh hint when asked', () => {
    const ics = buildIcs({
      name: 'وقتی',
      events: [],
      refreshIntervalMinutes: 15,
      now: NOW,
    });
    expect(ics).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT15M');
    expect(ics).toContain('X-PUBLISHED-TTL:PT15M');
  });

  it('names the calendar for both the modern and legacy properties', () => {
    const ics = buildIcs({ name: 'نوبت‌های من', events: [], now: NOW });
    // X-WR-CALNAME is what Apple and Google actually read.
    expect(ics).toContain('X-WR-CALNAME:نوبت‌های من');
    expect(ics).toContain('NAME:نوبت‌های من');
  });

  it('stamps every event from the injected clock, keeping output deterministic', () => {
    const ics = buildIcs({ name: 'وقتی', events: [event()], now: NOW });
    expect(ics).toContain('DTSTAMP:20260718T060000Z');
  });

  it('produces byte-identical output for identical input', () => {
    const args = { name: 'وقتی', events: [event()], now: NOW };
    expect(buildIcs(args)).toBe(buildIcs(args));
  });

  it('keeps a long Persian description valid after folding', () => {
    const ics = buildIcs({
      name: 'وقتی',
      events: [event({ description: 'اصلاح مو و صورت '.repeat(20) })],
      now: NOW,
    });
    for (const physicalLine of ics.split('\r\n')) {
      expect(new TextEncoder().encode(physicalLine).length).toBeLessThanOrEqual(
        75,
      );
    }
  });
});
