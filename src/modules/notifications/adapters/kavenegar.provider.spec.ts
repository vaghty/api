import { KavenegarSmsProvider } from './kavenegar.provider';
import { Language } from '../../../common/enums';

const CONFIG_VALUES: Record<string, string> = {
  'sms.kavenegarApiKey': 'api-key-123',
  'sms.kavenegarSender': '10001234',
  'sms.kavenegarOtpTemplate': 'uranium-otp',
};

function makeProvider(): KavenegarSmsProvider {
  const config = { getOrThrow: jest.fn((key: string) => CONFIG_VALUES[key]) };
  return new KavenegarSmsProvider(config as never);
}

function mockFetchOnce(ok: boolean, status: number, body: unknown): void {
  (global.fetch as jest.Mock).mockResolvedValueOnce({
    ok,
    status,
    json: async () => body,
  });
}

describe('KavenegarSmsProvider', () => {
  beforeEach(() => {
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn();
  });

  describe('sendOtp — Verify/Lookup API', () => {
    it('builds the lookup URL with the local-format receptor, code as token, and configured template', async () => {
      mockFetchOnce(true, 200, { return: { status: 200 } });
      const provider = makeProvider();

      await provider.sendOtp('+989120000001', '12345', Language.FA);

      const [url] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toContain('/api-key-123/verify/lookup.json');
      expect(url).toContain('receptor=09120000001');
      expect(url).toContain('token=12345');
      expect(url).toContain('template=uranium-otp');
    });

    it('Kavenegar return.status !== 200 throws', async () => {
      mockFetchOnce(true, 200, { return: { status: 400, message: 'bad receptor' } });
      const provider = makeProvider();
      await expect(
        provider.sendOtp('+989120000001', '12345', Language.FA),
      ).rejects.toThrow(/status=400/);
    });

    it('a network/timeout error propagates unchanged (the adapter never retries internally)', async () => {
      (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('network unreachable'));
      const provider = makeProvider();
      await expect(
        provider.sendOtp('+989120000001', '12345', Language.FA),
      ).rejects.toThrow('network unreachable');
    });

    it('a non-ok HTTP response throws with the status code', async () => {
      mockFetchOnce(false, 500, {});
      const provider = makeProvider();
      await expect(
        provider.sendOtp('+989120000001', '12345', Language.FA),
      ).rejects.toThrow(/Kavenegar HTTP 500/);
    });
  });

  describe('sendTemplate — regular Send API', () => {
    it('sends the already-rendered body verbatim, never re-rendering it itself', async () => {
      mockFetchOnce(true, 200, { return: { status: 200 } });
      const provider = makeProvider();

      await provider.sendTemplate('+989120000001', 'reservation_confirmed', {
        body: 'Your booking is confirmed for 09:00',
      });

      const [url] = (global.fetch as jest.Mock).mock.calls[0];
      expect(url).toContain('/api-key-123/sms/send.json');
      expect(url).toContain('sender=10001234');
      expect(url).toContain('receptor=09120000001');
      // URLSearchParams form-encodes spaces as '+', not '%20' — decode via
      // the same query-string parser rather than decodeURIComponent, which
      // leaves '+' untouched.
      const message = new URLSearchParams(url.split('?')[1]).get('message');
      expect(message).toBe('Your booking is confirmed for 09:00');
    });

    it('Kavenegar return.status !== 200 throws', async () => {
      mockFetchOnce(true, 200, { return: { status: 402, message: 'insufficient credit' } });
      const provider = makeProvider();
      await expect(
        provider.sendTemplate('+989120000001', 'reservation_confirmed', { body: 'x' }),
      ).rejects.toThrow(/insufficient credit/);
    });
  });
});
