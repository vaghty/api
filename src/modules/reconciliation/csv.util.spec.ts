import { toCsv } from './csv.util';

describe('toCsv', () => {
  it('writes a header even when there are no rows', () => {
    expect(toCsv(['a', 'b'], [])).toBe('a,b\r\n');
  });

  it('emits columns in the declared order, not the object’s', () => {
    expect(toCsv(['b', 'a'], [{ a: 1, b: 2 }])).toBe('b,a\r\n2,1\r\n');
  });

  it('leaves a missing or null cell empty rather than writing "undefined"', () => {
    expect(toCsv(['a', 'b'], [{ a: null }])).toBe('a,b\r\n,\r\n');
  });

  it('quotes cells containing a comma, quote, or newline', () => {
    expect(toCsv(['x'], [{ x: 'a,b' }])).toBe('x\r\n"a,b"\r\n');
    expect(toCsv(['x'], [{ x: 'say "hi"' }])).toBe('x\r\n"say ""hi"""\r\n');
    expect(toCsv(['x'], [{ x: 'line1\nline2' }])).toBe(
      'x\r\n"line1\nline2"\r\n',
    );
  });

  it('neutralises a leading character Excel would run as a formula', () => {
    // A provider display name is user-controlled and lands in an export an
    // accountant opens. Without this, `=cmd|...` executes on their machine.
    for (const dangerous of ['=1+1', '+1', '-1', '@SUM(A1)']) {
      expect(toCsv(['x'], [{ x: dangerous }])).toBe(`x\r\n\t${dangerous}\r\n`);
    }
  });

  it('still quotes a formula-prefixed cell that also contains a comma', () => {
    expect(toCsv(['x'], [{ x: '=a,b' }])).toBe('x\r\n"\t=a,b"\r\n');
  });

  it('passes ordinary numbers and Persian text through untouched', () => {
    expect(toCsv(['n', 'name'], [{ n: 1_500_000, name: 'سالن زیبایی' }])).toBe(
      'n,name\r\n1500000,سالن زیبایی\r\n',
    );
  });
});
