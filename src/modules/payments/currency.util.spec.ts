import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  fromTomanResponse,
  toGatewayAmount,
  toIpgAmountRial,
  toRefundAmountToman,
  toSettlementAmountToman,
} from './currency.util';

describe('toGatewayAmount — the 10x firewall', () => {
  it('IRR passes the Rial amount through unchanged', () => {
    expect(toGatewayAmount(500_000, 'IRR')).toBe(500_000);
    expect(toGatewayAmount(0, 'IRR')).toBe(0);
  });

  it('TMN divides a Toman-divisible amount by 10', () => {
    expect(toGatewayAmount(500_000, 'TMN')).toBe(50_000);
    expect(toGatewayAmount(10, 'TMN')).toBe(1);
  });

  it('TMN on a non-divisible-by-10 amount throws rather than silently rounding', () => {
    expect(() => toGatewayAmount(500_005, 'TMN')).toThrow(
      /not Toman-divisible/,
    );
  });

  it('TMN of exactly 0 is valid (0 is divisible by 10)', () => {
    expect(toGatewayAmount(0, 'TMN')).toBe(0);
  });
});

/**
 * Static-analysis guard for the roadmap's own rule: "toGatewayAmount is
 * called only from inside ZarinpalPaymentProvider — never from
 * PaymentsService, a controller, or ReservationsService." A regression here
 * (someone converting Rial->Toman inline in the service layer, bypassing
 * this firewall) is exactly the class of bug that produces a silent 10x
 * pricing error — worth catching at test time, not in a bank statement.
 */
describe('toGatewayAmount call-site discipline (grep-style)', () => {
  const paymentsModuleDir = join(__dirname);

  /**
   * Strips block and line comments before searching. Without this, the
   * doc-comment in payments.service.ts that explains "conversion does NOT
   * happen here, see toGatewayAmount()" trips a naive substring search —
   * proving the constraint in prose is exactly what would otherwise produce
   * a false positive against the rule the prose itself documents.
   */
  function stripComments(source: string): string {
    return source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
  }

  function collectTsFiles(dir: string): string[] {
    const entries = readdirSync(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...collectTsFiles(full));
      } else if (
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.spec.ts') &&
        entry.name !== 'currency.util.ts'
      ) {
        files.push(full);
      }
    }
    return files;
  }

  it('is called from the Zarinpal adapter and nowhere else in modules/payments', () => {
    const callers = collectTsFiles(paymentsModuleDir).filter((file) =>
      stripComments(readFileSync(file, 'utf8')).includes('toGatewayAmount('),
    );
    const relative = callers.map((f) => f.replace(paymentsModuleDir, ''));
    expect(relative).toEqual(['/adapters/zarinpal.provider.ts']);
  });

  it('payments.service.ts never calls a gateway amount conversion itself — it hands off the raw Rial value and lets the adapter convert', () => {
    const serviceSource = stripComments(
      readFileSync(join(paymentsModuleDir, 'payments.service.ts'), 'utf8'),
    );
    expect(serviceSource).not.toMatch(/toGatewayAmount/);
    expect(serviceSource).not.toMatch(/amountRial\s*\/\s*10\b/);
  });
});

describe('Vandar unit firewall', () => {
  describe('toIpgAmountRial', () => {
    it('passes Rial through unchanged — IPG takes Rial', () => {
      expect(toIpgAmountRial(2_650_000)).toBe(2_650_000);
    });

    it('accepts an amount that is not a whole Toman', () => {
      // IPG has no Toman divisibility requirement; only settlement does.
      expect(toIpgAmountRial(16_205)).toBe(16_205);
    });

    it('rejects a non-integer', () => {
      expect(() => toIpgAmountRial(100.5)).toThrow(/not an integer/);
    });

    it('rejects zero and negatives', () => {
      expect(() => toIpgAmountRial(0)).toThrow(/must be positive/);
      expect(() => toIpgAmountRial(-1)).toThrow(/must be positive/);
    });
  });

  describe('toSettlementAmountToman', () => {
    it('divides Rial into Toman — settlement takes Toman', () => {
      expect(toSettlementAmountToman(2_000_000)).toBe(200_000);
    });

    it('refuses an amount that is not a whole number of Toman', () => {
      // Rounding here would make the payout disagree with the ledger.
      expect(() => toSettlementAmountToman(2_000_005)).toThrow(
        /not a whole number of Toman/,
      );
    });

    it('rejects non-integers, zero and negatives', () => {
      expect(() => toSettlementAmountToman(100.5)).toThrow(/not an integer/);
      expect(() => toSettlementAmountToman(0)).toThrow(/must be positive/);
      expect(() => toSettlementAmountToman(-10)).toThrow(/must be positive/);
    });
  });

  describe('toRefundAmountToman', () => {
    it('divides Rial into Toman', () => {
      expect(toRefundAmountToman(150_000)).toBe(15_000);
    });

    it('refuses a fractional Toman', () => {
      expect(() => toRefundAmountToman(150_001)).toThrow(
        /not a whole number of Toman/,
      );
    });

    it('rejects non-integers, zero and negatives', () => {
      expect(() => toRefundAmountToman(1.5)).toThrow(/not an integer/);
      expect(() => toRefundAmountToman(0)).toThrow(/must be positive/);
      expect(() => toRefundAmountToman(-10)).toThrow(/must be positive/);
    });
  });

  describe('fromTomanResponse', () => {
    it('multiplies a reported Toman figure back into Rial', () => {
      expect(fromTomanResponse(216_759_900)).toBe(2_167_599_000);
    });

    it('accepts a zero balance', () => {
      expect(fromTomanResponse(0)).toBe(0);
    });

    it('rejects a non-integer or negative report', () => {
      expect(() => fromTomanResponse(1.5)).toThrow(/non-negative integer/);
      expect(() => fromTomanResponse(-1)).toThrow(/non-negative integer/);
    });
  });

  describe('round-tripping', () => {
    it('survives Rial → Toman → Rial without drift', () => {
      for (const rial of [10, 16_200, 150_000, 2_500_000, 100_000_000]) {
        expect(fromTomanResponse(toSettlementAmountToman(rial))).toBe(rial);
      }
    });
  });
});
