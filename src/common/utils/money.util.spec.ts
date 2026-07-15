import { formatRial } from './money.util';

describe('formatRial', () => {
  it('adds thousands separators', () => {
    expect(formatRial(1_500_000)).toBe('1,500,000');
  });

  it('handles small amounts with no separator needed', () => {
    expect(formatRial(500)).toBe('500');
  });

  it('handles zero', () => {
    expect(formatRial(0)).toBe('0');
  });
});
