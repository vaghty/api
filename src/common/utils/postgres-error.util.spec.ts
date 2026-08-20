import { isPostgresErrorCode } from './postgres-error.util';

describe('isPostgresErrorCode', () => {
  it('matches an object with the exact sqlstate code', () => {
    expect(isPostgresErrorCode({ code: '23P01' }, '23P01')).toBe(true);
  });

  it('rejects a different code', () => {
    expect(isPostgresErrorCode({ code: '23505' }, '23P01')).toBe(false);
  });

  it('rejects null', () => {
    expect(isPostgresErrorCode(null, '23P01')).toBe(false);
  });

  it('rejects a non-object (string, number, undefined)', () => {
    expect(isPostgresErrorCode('23P01', '23P01')).toBe(false);
    expect(isPostgresErrorCode(42, '23P01')).toBe(false);
    expect(isPostgresErrorCode(undefined, '23P01')).toBe(false);
  });

  it('rejects an object with no code property', () => {
    expect(isPostgresErrorCode({ message: 'oops' }, '23P01')).toBe(false);
  });

  it('a real Error instance without a .code property does not match', () => {
    expect(isPostgresErrorCode(new Error('generic'), '23P01')).toBe(false);
  });

  it('a real Error instance WITH a matching .code property does match (the actual pg driver shape)', () => {
    const pgLikeError = Object.assign(new Error('exclusion violation'), {
      code: '23P01',
    });
    expect(isPostgresErrorCode(pgLikeError, '23P01')).toBe(true);
  });
});
