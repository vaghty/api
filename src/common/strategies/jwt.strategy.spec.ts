import { ConfigService } from '@nestjs/config';
import { JwtStrategy } from './jwt.strategy';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * validate() runs only after passport has already verified signature + expiry
 * against the configured secret, so its whole job is to project the verified
 * claims onto request.user. These tests pin that contract.
 */
describe('JwtStrategy', () => {
  function build(): JwtStrategy {
    const config = {
      getOrThrow: jest.fn().mockReturnValue('test-access-secret'),
    } as unknown as ConfigService;
    return new JwtStrategy(config);
  }

  it('returns the typed payload unchanged', () => {
    const strategy = build();
    const payload: JwtPayload = {
      sub: 'client-1',
      role: 'client',
      phone: '+989123456789',
    };
    expect(strategy.validate(payload)).toEqual(payload);
  });

  it('projects exactly sub/role/phone (no extra smuggled claims)', () => {
    const strategy = build();
    const payload = {
      sub: 'provider-1',
      role: 'provider',
      phone: '+989120000000',
      iat: 123,
      exp: 456,
      injected: 'ignore-me',
    } as unknown as JwtPayload;

    expect(strategy.validate(payload)).toEqual({
      sub: 'provider-1',
      role: 'provider',
      phone: '+989120000000',
    });
  });
});
