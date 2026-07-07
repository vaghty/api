import { normalizeIranPhone, toLocalIranFormat } from './phone.util';
import { DomainException } from '../exceptions/domain.exception';

describe('normalizeIranPhone', () => {
  const CANONICAL = '+989123456789';

  // Every accepted input form for the same number must collapse to one E.164.
  it.each([
    ['local trunk 0', '09123456789'],
    ['bare national', '9123456789'],
    ['country code no plus', '989123456789'],
    ['plus country code', '+989123456789'],
    ['double-zero international', '00989123456789'],
    ['spaces', '0912 345 6789'],
    ['dashes', '0912-345-6789'],
    ['parens and dot', '(0912).345.6789'],
    ['persian digits', '۰۹۱۲۳۴۵۶۷۸۹'],
    ['persian digits with +98', '+۹۸۹۱۲۳۴۵۶۷۸۹'],
    ['arabic-indic digits', '٠٩١٢٣٤٥٦٧٨٩'],
  ])('normalizes %s to canonical E.164', (_label, input) => {
    expect(normalizeIranPhone(input)).toBe(CANONICAL);
  });

  it.each([
    ['empty', ''],
    ['too short', '0912345'],
    ['too long', '0912345678901'],
    ['landline (not 9-prefixed national)', '02112345678'],
    ['non-iranian country code', '+14155552671'],
    ['letters', 'not-a-phone'],
    ['national not starting with 9', '0812345678'],
  ])('rejects %s with a VALIDATION_ERROR DomainException', (_label, input) => {
    expect(() => normalizeIranPhone(input)).toThrow(DomainException);
    try {
      normalizeIranPhone(input);
    } catch (err) {
      expect((err as DomainException).code).toBe('VALIDATION_ERROR');
    }
  });

  it('is idempotent — normalizing an already-canonical number returns it unchanged', () => {
    expect(normalizeIranPhone(CANONICAL)).toBe(CANONICAL);
  });
});

describe('toLocalIranFormat', () => {
  it('converts E.164 to the local 0-prefixed form', () => {
    expect(toLocalIranFormat('+989123456789')).toBe('09123456789');
  });

  it('round-trips with normalizeIranPhone', () => {
    const local = toLocalIranFormat(normalizeIranPhone('09123456789'));
    expect(normalizeIranPhone(local)).toBe('+989123456789');
  });

  it('rejects a non-canonical input (programming error, not user input)', () => {
    expect(() => toLocalIranFormat('09123456789')).toThrow(DomainException);
  });
});
