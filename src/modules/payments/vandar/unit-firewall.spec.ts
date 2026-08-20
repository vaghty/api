import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/**
 * A grep test, not a behaviour test — and the only kind that can catch this
 * particular mistake.
 *
 * Vandar takes Rial on IPG and Toman on settlement and refund. The bug this
 * guards against is not a wrong conversion; it is a MISSING one — someone
 * writing `amount: payout.amountRial` into a settlement body, which
 * typechecks perfectly, passes every unit test written against a mocked HTTP
 * client, and undercharges or overpays by a factor of ten against real money.
 *
 * So: every `amount` sent to Vandar must be produced by a named converter
 * from currency.util.ts. No exceptions, and no bare arithmetic.
 */
const VANDAR_DIR = join(__dirname);
const CONVERTERS = [
  'toIpgAmountRial',
  'toSettlementAmountToman',
  'toRefundAmountToman',
  'fromTomanResponse',
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [full] : [];
  });
}

describe('Vandar unit firewall', () => {
  const files = sourceFiles(VANDAR_DIR);

  it('finds the adapter sources it is meant to police', () => {
    expect(files.some((f) => f.includes('vandar-gateway.adapter'))).toBe(true);
    expect(files.some((f) => f.includes('vandar-payout.adapter'))).toBe(true);
    expect(files.some((f) => f.includes('vandar-refund.adapter'))).toBe(true);
  });

  it('never assigns a raw *Rial value straight into an outgoing amount field', () => {
    const offenders: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf-8')
        .split('\n')
        .forEach((line, index) => {
          // e.g. `amount: request.amountRial,` — a missing conversion.
          if (/\bamount(_toman)?:\s*[A-Za-z_.]*[Rr]ial\b/.test(line)) {
            offenders.push(`${file}:${index + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it('never does bare arithmetic on an amount in an adapter', () => {
    // A hand-rolled `/ 10` bypasses the divisibility assertion that stops a
    // fractional Toman being silently rounded away.
    const offenders: string[] = [];
    for (const file of files.filter((f) => f.includes('adapter'))) {
      readFileSync(file, 'utf-8')
        .split('\n')
        .forEach((line, index) => {
          if (/[Aa]mount\w*\s*[*/]\s*10\b/.test(line)) {
            offenders.push(`${file}:${index + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it('routes every adapter that sends an amount through a named converter', () => {
    for (const file of files.filter((f) => f.includes('adapter'))) {
      const source = readFileSync(file, 'utf-8');
      if (!/\bamount\b/.test(source)) continue;
      expect(CONVERTERS.some((fn) => source.includes(fn))).toBe(true);
    }
  });
});
