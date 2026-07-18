import { KavenegarApi } from 'kavenegar';
import { KavenegarSmsProvider } from './kavenegar.provider';
import { Language } from '../../../common/enums';

jest.mock('kavenegar', () => ({ KavenegarApi: jest.fn() }));

const CONFIG_VALUES: Record<string, string> = {
  'sms.kavenegarApiKey': 'api-key-123',
  'sms.kavenegarSender': '10001234',
  'sms.kavenegarOtpTemplate': 'vaghty-otp',
};

function makeProvider(): KavenegarSmsProvider {
  const config = { getOrThrow: jest.fn((key: string) => CONFIG_VALUES[key]) };
  return new KavenegarSmsProvider(config as never);
}

/** Stubs the SDK client returned by KavenegarApi() with the given method mocks. */
function mockClient(methods: {
  VerifyLookup?: jest.Mock;
  Send?: jest.Mock;
}): void {
  (KavenegarApi as jest.Mock).mockReturnValue({
    VerifyLookup: methods.VerifyLookup ?? jest.fn(),
    Send: methods.Send ?? jest.fn(),
  });
}

describe('KavenegarSmsProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('sendOtp — VerifyLookup', () => {
    it('calls VerifyLookup with the local-format receptor, code as token, and configured template', async () => {
      const VerifyLookup = jest.fn((_data, cb) => cb([], 200, 'OK'));
      mockClient({ VerifyLookup });
      const provider = makeProvider();

      await provider.sendOtp('+989120000001', '12345', Language.FA);

      expect(KavenegarApi).toHaveBeenCalledWith({ apikey: 'api-key-123' });
      expect(VerifyLookup).toHaveBeenCalledWith(
        { receptor: '09120000001', token: '12345', template: 'vaghty-otp' },
        expect.any(Function),
      );
    });

    it('Kavenegar status !== 200 throws', async () => {
      const VerifyLookup = jest.fn((_data, cb) =>
        cb([], 400, 'bad receptor'),
      );
      mockClient({ VerifyLookup });
      const provider = makeProvider();
      await expect(
        provider.sendOtp('+989120000001', '12345', Language.FA),
      ).rejects.toThrow(/status=400/);
    });

    it('a network error (SDK collapses the callback to one argument) is treated as a failure', async () => {
      // Mirrors the real SDK's error branch: callback(JSON.stringify({ error })),
      // leaving status/message undefined.
      const VerifyLookup = jest.fn((_data, cb) =>
        cb(JSON.stringify({ error: 'network unreachable' })),
      );
      mockClient({ VerifyLookup });
      const provider = makeProvider();
      await expect(
        provider.sendOtp('+989120000001', '12345', Language.FA),
      ).rejects.toThrow(/status=undefined/);
    });

    it('times out if the SDK never invokes the callback (adapter enforces its own timeout)', async () => {
      jest.useFakeTimers();
      const VerifyLookup = jest.fn();
      mockClient({ VerifyLookup });
      const provider = makeProvider();

      const result = provider.sendOtp('+989120000001', '12345', Language.FA);
      const assertion = expect(result).rejects.toThrow(
        'Kavenegar request timed out',
      );
      await jest.advanceTimersByTimeAsync(5_000);
      await assertion;

      jest.useRealTimers();
    });
  });

  describe('sendTemplate — Send', () => {
    it('sends the already-rendered body verbatim, never re-rendering it itself', async () => {
      const Send = jest.fn((_data, cb) => cb([], 200, 'OK'));
      mockClient({ Send });
      const provider = makeProvider();

      await provider.sendTemplate('+989120000001', 'reservation_confirmed', {
        body: 'Your booking is confirmed for 09:00',
      });

      expect(Send).toHaveBeenCalledWith(
        {
          receptor: '09120000001',
          sender: '10001234',
          message: 'Your booking is confirmed for 09:00',
        },
        expect.any(Function),
      );
    });

    it('Kavenegar status !== 200 throws', async () => {
      const Send = jest.fn((_data, cb) => cb([], 402, 'insufficient credit'));
      mockClient({ Send });
      const provider = makeProvider();
      await expect(
        provider.sendTemplate('+989120000001', 'reservation_confirmed', {
          body: 'x',
        }),
      ).rejects.toThrow(/insufficient credit/);
    });
  });
});
