import { AuthService } from './auth.service';
import { AuthSubjectType, Language } from '../../common/enums';

const CONFIG_VALUES: Record<string, string | number> = {
  'otp.ttlSeconds': 120,
  'jwt.refreshTtl': '30d',
};

function makeConfig() {
  return { getOrThrow: jest.fn((key: string) => CONFIG_VALUES[key]) } as never;
}

function makeDeps() {
  const otpService = {
    issue: jest
      .fn()
      .mockResolvedValue({ code: '12345', expiresInSeconds: 120 }),
    verify: jest.fn().mockResolvedValue(undefined),
  };
  const refreshTokenRepository = {
    findByHash: jest.fn(),
    insertFor: jest.fn(),
    revoke: jest.fn(),
    revokeAllForSubject: jest.fn(),
  };
  const clientRepository = {
    findByPhone: jest.fn().mockResolvedValue(null),
    createVerified: jest.fn(),
    findById: jest.fn(),
  };
  const providerRepository = {
    findByPhone: jest.fn().mockResolvedValue(null),
    createVerified: jest.fn(),
    findById: jest.fn(),
  };
  const providersService = {
    computeProfileComplete: jest.fn().mockResolvedValue(false),
  };
  const adminRepository = {
    findActiveByPhone: jest.fn(),
    findById: jest.fn(),
  };
  const notificationsService = {
    sendOtp: jest.fn(),
  };
  const jwtService = {
    sign: jest.fn().mockReturnValue('signed.jwt.token'),
  };
  const dataSource = {
    transaction: jest.fn(async (cb: (em: unknown) => unknown) => cb({})),
  };
  return {
    otpService,
    refreshTokenRepository,
    clientRepository,
    providerRepository,
    providersService,
    adminRepository,
    notificationsService,
    jwtService,
    dataSource,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>): AuthService {
  return new AuthService(
    deps.otpService as never,
    deps.refreshTokenRepository as never,
    deps.clientRepository as never,
    deps.providerRepository as never,
    deps.providersService as never,
    deps.adminRepository as never,
    deps.notificationsService as never,
    deps.jwtService as never,
    makeConfig(),
    deps.dataSource as never,
  );
}

describe('AuthService', () => {
  const originalPepper = process.env.OTP_PEPPER;
  beforeAll(() => {
    // refresh()/logout() hash the raw refresh token via hashWithPepper() to
    // derive the lookup key — same requirement as OtpService's own spec.
    process.env.OTP_PEPPER = 'test-otp-pepper-0123456789';
  });
  afterAll(() => {
    process.env.OTP_PEPPER = originalPepper;
  });
  afterEach(() => jest.useRealTimers());

  describe('requestOtp — the admin no-oracle gate', () => {
    it('role=admin with an unknown phone returns success WITHOUT issuing or sending a code', async () => {
      const deps = makeDeps();
      deps.adminRepository.findActiveByPhone.mockResolvedValue(null);
      const service = makeService(deps);

      const result = await service.requestOtp(
        { phone: '09120000000', role: AuthSubjectType.ADMIN },
        'fa',
      );

      expect(result.expiresInSeconds).toBe(120);
      expect(deps.otpService.issue).not.toHaveBeenCalled();
      expect(deps.notificationsService.sendOtp).not.toHaveBeenCalled();
    });

    it('role=admin with a KNOWN admin phone issues and sends normally', async () => {
      const deps = makeDeps();
      deps.adminRepository.findActiveByPhone.mockResolvedValue({
        id: 'admin-1',
        phone: '+989000000000',
      });
      const service = makeService(deps);

      await service.requestOtp(
        { phone: '09000000000', role: AuthSubjectType.ADMIN },
        'fa',
      );

      expect(deps.otpService.issue).toHaveBeenCalled();
      expect(deps.notificationsService.sendOtp).toHaveBeenCalled();
    });

    it('role=client/provider never consults the admin repository at all', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      await service.requestOtp(
        { phone: '09120000001', role: AuthSubjectType.CLIENT },
        'fa',
      );

      expect(deps.adminRepository.findActiveByPhone).not.toHaveBeenCalled();
      expect(deps.otpService.issue).toHaveBeenCalled();
    });

    it('normalizes the phone before issuing (accepts local 0912... format)', async () => {
      const deps = makeDeps();
      const service = makeService(deps);

      await service.requestOtp(
        { phone: '09120000001', role: AuthSubjectType.CLIENT },
        'fa',
      );

      expect(deps.otpService.issue).toHaveBeenCalledWith(
        '+989120000001',
        expect.any(String),
      );
      expect(deps.notificationsService.sendOtp).toHaveBeenCalledWith(
        '+989120000001',
        '12345',
        Language.FA,
      );
    });
  });

  describe('verifyOtp — find-or-create + session issuance', () => {
    it('a brand-new client phone creates the row on first verification', async () => {
      const deps = makeDeps();
      deps.clientRepository.findByPhone.mockResolvedValue(null);
      deps.clientRepository.createVerified.mockResolvedValue({
        id: 'client-1',
        phone: '+989120000001',
      });
      const service = makeService(deps);

      const result = await service.verifyOtp(
        { phone: '09120000001', role: AuthSubjectType.CLIENT, code: '12345' },
        'fa',
      );

      expect(deps.clientRepository.createVerified).toHaveBeenCalledWith(
        '+989120000001',
        Language.FA,
        expect.anything(),
      );
      expect(result.profileComplete).toBe(true); // clients have no onboarding
      expect(result.role).toBe(AuthSubjectType.CLIENT);
      expect(result.accessToken).toBe('signed.jwt.token');
    });

    it('an existing client phone reuses the row instead of creating a duplicate', async () => {
      const deps = makeDeps();
      deps.clientRepository.findByPhone.mockResolvedValue({
        id: 'client-1',
        phone: '+989120000001',
      });
      const service = makeService(deps);

      await service.verifyOtp(
        { phone: '09120000001', role: AuthSubjectType.CLIENT, code: '12345' },
        'fa',
      );

      expect(deps.clientRepository.createVerified).not.toHaveBeenCalled();
    });

    it("a provider's profileComplete is delegated to ProvidersService.computeProfileComplete", async () => {
      const deps = makeDeps();
      deps.providerRepository.findByPhone.mockResolvedValue({
        id: 'provider-1',
        phone: '+989350000001',
      });
      deps.providersService.computeProfileComplete.mockResolvedValue(true);
      const service = makeService(deps);

      const result = await service.verifyOtp(
        { phone: '09350000001', role: AuthSubjectType.PROVIDER, code: '12345' },
        'fa',
      );

      expect(deps.providersService.computeProfileComplete).toHaveBeenCalledWith(
        'provider-1',
      );
      expect(result.profileComplete).toBe(true);
    });

    it('admin verification for an unknown admin phone throws UNAUTHORIZED (defensive — no code was ever sent to reach here)', async () => {
      const deps = makeDeps();
      deps.adminRepository.findActiveByPhone.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.verifyOtp(
          { phone: '09000000000', role: AuthSubjectType.ADMIN, code: '12345' },
          'fa',
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    });
  });

  describe('refresh — rotation and reuse detection', () => {
    function tokenRow(overrides: Record<string, unknown> = {}) {
      return {
        id: 'rt-1',
        subjectType: AuthSubjectType.CLIENT,
        clientId: 'client-1',
        providerId: null,
        adminId: null,
        revokedAt: null,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
        ...overrides,
      };
    }

    it('an unknown token hash -> REFRESH_TOKEN_INVALID', async () => {
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue(null);
      const service = makeService(deps);
      await expect(
        service.refresh({ refreshToken: 'nope' }),
      ).rejects.toMatchObject({
        code: 'REFRESH_TOKEN_INVALID',
      });
    });

    it('a REVOKED token (reuse of a rotated token) kills the whole family and rejects', async () => {
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue(
        tokenRow({ revokedAt: new Date('2026-01-01T00:00:00Z') }),
      );
      const service = makeService(deps);

      await expect(
        service.refresh({ refreshToken: 'stolen' }),
      ).rejects.toMatchObject({
        code: 'REFRESH_TOKEN_INVALID',
      });
      expect(
        deps.refreshTokenRepository.revokeAllForSubject,
      ).toHaveBeenCalledWith(AuthSubjectType.CLIENT, 'client-1');
    });

    it('an expired (but never-revoked) token -> REFRESH_TOKEN_INVALID, no family kill', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2027-06-01T00:00:00Z'));
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue(
        tokenRow({ expiresAt: new Date('2027-01-01T00:00:00Z') }),
      );
      const service = makeService(deps);

      await expect(
        service.refresh({ refreshToken: 'stale' }),
      ).rejects.toMatchObject({
        code: 'REFRESH_TOKEN_INVALID',
      });
      expect(
        deps.refreshTokenRepository.revokeAllForSubject,
      ).not.toHaveBeenCalled();
    });

    it('a valid token whose subject no longer exists -> REFRESH_TOKEN_INVALID', async () => {
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue(tokenRow());
      deps.clientRepository.findById.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.refresh({ refreshToken: 'orphaned' }),
      ).rejects.toMatchObject({
        code: 'REFRESH_TOKEN_INVALID',
      });
    });

    it('happy path: revokes the old row and issues a brand-new pair', async () => {
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue(tokenRow());
      deps.clientRepository.findById.mockResolvedValue({
        id: 'client-1',
        phone: '+989120000001',
      });
      const service = makeService(deps);

      const result = await service.refresh({ refreshToken: 'valid-token' });

      expect(deps.refreshTokenRepository.revoke).toHaveBeenCalledWith(
        'rt-1',
        expect.anything(),
      );
      expect(deps.refreshTokenRepository.insertFor).toHaveBeenCalled();
      expect(result.accessToken).toBe('signed.jwt.token');
      expect(result.refreshToken).toBeDefined();
    });
  });

  describe('logout', () => {
    it('an unknown token is a silent no-op (never errors, never doubles as an existence probe)', async () => {
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue(null);
      const service = makeService(deps);

      await expect(
        service.logout(
          { refreshToken: 'unknown' },
          { sub: 'client-1', role: 'client', phone: '+989120000001' },
        ),
      ).resolves.toBeUndefined();
      expect(deps.refreshTokenRepository.revoke).not.toHaveBeenCalled();
    });

    it('a token belonging to someone ELSE is also a silent no-op', async () => {
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue({
        id: 'rt-1',
        subjectType: AuthSubjectType.CLIENT,
        clientId: 'someone-else',
        providerId: null,
        adminId: null,
      });
      const service = makeService(deps);

      await service.logout(
        { refreshToken: 'not-mine' },
        { sub: 'client-1', role: 'client', phone: '+989120000001' },
      );
      expect(deps.refreshTokenRepository.revoke).not.toHaveBeenCalled();
    });

    it("the caller's own token is revoked", async () => {
      const deps = makeDeps();
      deps.refreshTokenRepository.findByHash.mockResolvedValue({
        id: 'rt-1',
        subjectType: AuthSubjectType.CLIENT,
        clientId: 'client-1',
        providerId: null,
        adminId: null,
      });
      const service = makeService(deps);

      await service.logout(
        { refreshToken: 'mine' },
        { sub: 'client-1', role: 'client', phone: '+989120000001' },
      );
      expect(deps.refreshTokenRepository.revoke).toHaveBeenCalledWith('rt-1');
    });
  });
});
