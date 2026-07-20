import { KavenegarTemplateCheck } from './kavenegar-template.check';

const DEFAULTS: Record<string, string | undefined> = {
  'sms.provider': 'kavenegar',
  'sms.kavenegarApiKey': 'api-key-123',
  'sms.kavenegarOtpTemplate': 'vaghtyotp',
};

function makeCheck(
  overrides: Record<string, string | undefined> = {},
): KavenegarTemplateCheck {
  const values = { ...DEFAULTS, ...overrides };
  const config = {
    get: jest.fn((key: string) => values[key]),
    getOrThrow: jest.fn((key: string) => values[key]),
  };
  return new KavenegarTemplateCheck(config as never);
}

/** Queues one JSON response per fetch call, in order. */
function mockFetch(...responses: unknown[]): jest.Mock {
  const fetchMock = jest.fn();
  for (const body of responses) {
    fetchMock.mockResolvedValueOnce({
      status: 200,
      json: () => Promise.resolve(body),
    });
  }
  global.fetch = fetchMock as never;
  return fetchMock;
}

const ok = (entries: unknown, totalpages = '1') => ({
  return: { status: 200 },
  metadata: { totalpages },
  entries,
});

describe('KavenegarTemplateCheck', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('gating — must not touch the network unless explicitly enabled', () => {
    it('does nothing when SMS_PROVIDER is not kavenegar', async () => {
      const fetchMock = mockFetch();
      await makeCheck({ 'sms.provider': 'mock' }).onModuleInit();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does nothing when the API key is absent', async () => {
      const fetchMock = mockFetch();
      await makeCheck({ 'sms.kavenegarApiKey': undefined }).onModuleInit();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('never attempts to create a template — the check is read-only', async () => {
    const fetchMock = mockFetch(ok([]));

    await makeCheck().onModuleInit();

    for (const [url] of fetchMock.mock.calls as [string][]) {
      expect(url).not.toContain('addtemplate');
    }
  });

  it('warns when the template is missing', async () => {
    mockFetch(ok([{ name: 'somethingelse' }]));
    const check = makeCheck();
    const warn = jest.spyOn(check['logger'], 'warn').mockImplementation();

    await check.onModuleInit();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('does not exist on this Kavenegar account'),
    );
  });

  it('accepts an approved template (case-insensitive name match)', async () => {
    mockFetch(ok([{ name: 'VaghtyOtp', status: 'Approved' }]));
    const check = makeCheck();
    const warn = jest.spyOn(check['logger'], 'warn').mockImplementation();

    await check.onModuleInit();

    expect(warn).not.toHaveBeenCalled();
  });

  it('warns when the template exists but is not yet approved', async () => {
    mockFetch(ok([{ name: 'vaghtyotp', status: 'PendingReview' }]));
    const check = makeCheck();
    const warn = jest.spyOn(check['logger'], 'warn').mockImplementation();

    await check.onModuleInit();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('PendingReview'));
  });

  it('walks additional pages when the account has more than one', async () => {
    const fetchMock = mockFetch(
      ok([{ name: 'other' }], '2'),
      ok([{ name: 'vaghtyotp', status: 'Approved' }], '2'),
    );
    const check = makeCheck();
    const warn = jest.spyOn(check['logger'], 'warn').mockImplementation();

    await check.onModuleInit();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });

  describe('never fails boot', () => {
    it('swallows a Kavenegar error status', async () => {
      mockFetch({ return: { status: 403, message: 'invalid api key' } });
      await expect(makeCheck().onModuleInit()).resolves.toBeUndefined();
    });

    it('swallows a network/timeout rejection', async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new Error('timed out')) as never;
      await expect(makeCheck().onModuleInit()).resolves.toBeUndefined();
    });
  });

  it('never leaks the API key into a logged error message', async () => {
    mockFetch({ return: { status: 403, message: 'invalid api key' } });
    const check = makeCheck();
    const error = jest.spyOn(check['logger'], 'error').mockImplementation();

    await check.onModuleInit();

    expect(error).toHaveBeenCalled();
    const logged = (error.mock.calls[0] as string[])[0];
    expect(logged).not.toContain('api-key-123');
  });
});
