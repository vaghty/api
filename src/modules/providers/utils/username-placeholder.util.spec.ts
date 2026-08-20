import { derivePlaceholderUsername } from './username-placeholder.util';

describe('derivePlaceholderUsername', () => {
  it('strips non-digit characters and prefixes with "provider-"', () => {
    expect(derivePlaceholderUsername('+989121234567')).toBe(
      'provider-989121234567',
    );
  });

  it('is a pure function of the digits alone, ignoring formatting differences', () => {
    expect(derivePlaceholderUsername('0912-123-4567')).toBe(
      derivePlaceholderUsername('09121234567'),
    );
  });

  it('produces an empty digit suffix for a phone with no digits at all', () => {
    expect(derivePlaceholderUsername('+--')).toBe('provider-');
  });
});
