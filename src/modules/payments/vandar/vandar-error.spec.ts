import {
  isTransientVandarFailure,
  parseVandarError,
  VANDAR_SYNTHETIC_CODES,
} from './vandar-error';

describe('vandar error parsing', () => {
  describe('the three envelope shapes', () => {
    it('reads the plain IPG message form', () => {
      expect(
        parseVandarError(400, { status: 0, message: 'bad request' }),
      ).toEqual({
        code: VANDAR_SYNTHETIC_CODES.VALIDATION,
        message: 'bad request',
      });
    });

    it('reads the IPG errors[] form — the one their docs omit entirely', () => {
      // Verbatim shape observed live for an unlisted IP (docs/vandar.md §3.0).
      const parsed = parseVandarError(422, {
        status: 0,
        errors: ['آی‌پی درخواست برای این سرویس مجاز نیست.ایپی درخواست:1.2.3.4'],
      });
      expect(parsed.code).toBe(VANDAR_SYNTHETIC_CODES.VALIDATION);
      expect(parsed.message).toContain('1.2.3.4');
    });

    it('joins several complaints rather than reporting only the first', () => {
      // Live response when both the callback domain and the amount were wrong.
      const parsed = parseVandarError(422, {
        status: 0,
        errors: [
          'آدرس بازگشتی مطابقت ندارد.',
          'مبلغ نباید کوچکتر از 16200 باشد.',
        ],
      });
      expect(parsed.message).toContain('16200');
      expect(parsed.message).toContain('آدرس بازگشتی');
    });

    it('prefers the machine-readable code from the Bearer-service form', () => {
      const parsed = parseVandarError(400, {
        status: 0,
        code: 'not_enough_resource',
        error: 'اطلاعات ورودی صحیح نیست',
        errors: { amount: ['عدم کفایت موجودی'] },
      });
      expect(parsed.code).toBe('not_enough_resource');
      expect(parsed.message).toContain('عدم کفایت موجودی');
    });

    it('accepts a scalar value inside the errors map, not just an array', () => {
      // Vandar is not consistent about wrapping single messages in an array.
      const parsed = parseVandarError(400, {
        status: 0,
        errors: { amount: 'too small' },
      });
      expect(parsed.message).toBe('too small');
    });

    it('ignores a non-string, non-object errors field', () => {
      expect(
        parseVandarError(400, { status: 0, errors: 42 }).message,
      ).toContain('400');
    });

    it('flattens the object-shaped errors map', () => {
      const parsed = parseVandarError(400, {
        status: 0,
        errors: { amount: ['too small'], iban: ['blacklisted'] },
      });
      expect(parsed.message).toBe('too small | blacklisted');
    });
  });

  describe('synthesized codes', () => {
    it.each([
      [401, VANDAR_SYNTHETIC_CODES.UNAUTHORIZED],
      [403, VANDAR_SYNTHETIC_CODES.FORBIDDEN],
      [429, VANDAR_SYNTHETIC_CODES.RATE_LIMITED],
      [500, VANDAR_SYNTHETIC_CODES.SERVER],
      [502, VANDAR_SYNTHETIC_CODES.SERVER],
      [422, VANDAR_SYNTHETIC_CODES.VALIDATION],
      [400, VANDAR_SYNTHETIC_CODES.VALIDATION],
    ])('maps HTTP %i to %s', (status, expected) => {
      expect(parseVandarError(status, {}).code).toBe(expected);
    });

    it('falls back to unknown for an unmapped status', () => {
      expect(parseVandarError(418, {}).code).toBe(
        VANDAR_SYNTHETIC_CODES.UNKNOWN,
      );
    });

    it('never throws on a null or garbage body', () => {
      expect(parseVandarError(500, null).message).toContain('500');
      expect(parseVandarError(500, 'not json').message).toContain('500');
      expect(parseVandarError(500, undefined).message).toContain('500');
    });
  });

  describe('transience — the half that matters', () => {
    it.each([429, 500, 502, 503])(
      'treats HTTP %i as worth retrying',
      (status) => {
        expect(isTransientVandarFailure(status, 'anything')).toBe(true);
      },
    );

    it('treats a transport failure as worth retrying', () => {
      expect(
        isTransientVandarFailure(0, VANDAR_SYNTHETIC_CODES.TRANSPORT),
      ).toBe(true);
    });

    it('treats Vandar’s own server_error code as worth retrying', () => {
      expect(isTransientVandarFailure(400, 'server_error')).toBe(true);
    });

    it('does NOT retry an unlisted IP — it will fail identically forever', () => {
      expect(
        isTransientVandarFailure(422, VANDAR_SYNTHETIC_CODES.VALIDATION),
      ).toBe(false);
    });

    it('does NOT retry an amount below the gateway minimum', () => {
      expect(
        isTransientVandarFailure(422, VANDAR_SYNTHETIC_CODES.VALIDATION),
      ).toBe(false);
    });

    it('does NOT retry an insufficient wallet balance — that is a treasury problem', () => {
      expect(isTransientVandarFailure(400, 'not_enough_resource')).toBe(false);
    });

    it('does NOT retry a blacklisted IBAN', () => {
      expect(isTransientVandarFailure(400, 'iban_in_black_list')).toBe(false);
    });

    it('does NOT treat 401 as transient — the caller refreshes and replays instead', () => {
      expect(
        isTransientVandarFailure(401, VANDAR_SYNTHETIC_CODES.UNAUTHORIZED),
      ).toBe(false);
    });

    it('retries when the synthetic SERVER code arrives without a 5xx status', () => {
      // Belt and braces: the code alone is enough, independent of status.
      expect(isTransientVandarFailure(200, VANDAR_SYNTHETIC_CODES.SERVER)).toBe(
        true,
      );
    });

    it('does NOT retry a capability that is not provisioned', () => {
      expect(
        isTransientVandarFailure(403, VANDAR_SYNTHETIC_CODES.FORBIDDEN),
      ).toBe(false);
    });
  });
});
