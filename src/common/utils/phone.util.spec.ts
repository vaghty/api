import {
  normalizeIranPhone,
  toIranPhoneSearchPrefix,
  toLocalIranFormat,
} from './phone.util';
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

describe('toIranPhoneSearchPrefix', () => {
  // The regression this exists for: every phone is stored E.164, and an
  // Iranian operator types the local form. Without this, the search box
  // answers the input a human actually gives with silence.
  it.each([
    ['09981078085', '+989981078085'],
    ['+989981078085', '+989981078085'],
    ['00989981078085', '+989981078085'],
    ['989981078085', '+989981078085'],
    ['9981078085', '+989981078085'],
  ])('a whole number in any accepted shape: %s', (input) => {
    expect(toIranPhoneSearchPrefix(input)).toBe('+989981078085');
  });

  it.each([
    ['0998', '+98998'],
    ['0998107', '+98998107'],
    ['9', '+989'],
    ['09', '+989'],
    ['۰۹۹۸۱', '+989981'],
    ['0998-107', '+98998107'],
    ['0998 107', '+98998107'],
    // The documented ambiguity, pinned so it cannot drift silently: a bare
    // `98` is read as the START OF A NATIONAL NUMBER, not as a country code.
    // Iranian mobiles beginning 98 exist, and normalizeIranPhone only ever
    // strips `98` when a full ten digits follow it — this agrees with that.
    ['98', '+9898'],
  ])('a partial: %s -> %s', (input, expected) => {
    expect(toIranPhoneSearchPrefix(input)).toBe(expected);
  });

  it.each([
    ['not-a-phone'],
    ['A0000001'],
    ['3fa85f64-5717-4562-b3fc-2c963f66afa6'],
    // A trunk zero with nothing after it is a country code, not a number.
    ['0'],
    ['0098'],
    // National mobiles start with 9; 8 is not a leading slice of one.
    ['0812345'],
    // Longer than a national number can be.
    ['99810780851'],
    [''],
  ])('%s is not phone-shaped and returns null', (input) => {
    expect(toIranPhoneSearchPrefix(input)).toBeNull();
  });

  it('never throws — the caller needs an answer, not an exception', () => {
    expect(() => toIranPhoneSearchPrefix('%%%')).not.toThrow();
  });
});
