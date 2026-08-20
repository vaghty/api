import { readFileSync } from 'fs';
import { join } from 'path';
import { configValidationSchema } from './validation.schema';

/**
 * `.env.example` is the only instruction a new developer (or a deploy) gets
 * about what this service needs. When it drifts from the Joi schema the
 * failure is always the same shape: the app boots fine locally, then refuses
 * to start somewhere else over a variable nobody knew existed.
 *
 * This asserts the two are exactly 1:1 — every validated variable documented,
 * and nothing documented that the app ignores.
 */
describe('.env.example parity with the validation schema', () => {
  const exampleText = readFileSync(
    join(__dirname, '..', '..', '.env.example'),
    'utf-8',
  );

  const documented = new Set(
    exampleText
      .split('\n')
      .map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line.trim())?.[1])
      .filter((name): name is string => Boolean(name)),
  );

  const validated = new Set(
    Object.keys(configValidationSchema.describe().keys),
  );

  it('documents every variable the schema validates', () => {
    const missing = [...validated].filter((key) => !documented.has(key)).sort();
    expect(missing).toEqual([]);
  });

  it('documents nothing the schema does not know about', () => {
    const extra = [...documented].filter((key) => !validated.has(key)).sort();
    expect(extra).toEqual([]);
  });

  it('leaves every credential blank rather than shipping a fake value', () => {
    // A placeholder like `your-api-key` reads as configured to both a human
    // skimming the file and to Joi's `.required()`, so a missing credential
    // surfaces as a confusing gateway error instead of a boot failure.
    const secretish = /(SECRET|TOKEN|API_KEY|PEPPER|MERCHANT)/;
    /**
     * Names that contain a secret-ish word but hold no secret. Kept as an
     * explicit list rather than a cleverer regex: when someone adds a real
     * credential whose name happens to match one of these patterns, an
     * over-general exclusion would silently stop guarding it.
     */
    const notActuallySecrets = new Set([
      'VANDAR_TOKEN_REFRESH_CRON', // a cron expression
    ]);
    const offenders = exampleText
      .split('\n')
      .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim()))
      .filter((match): match is RegExpExecArray => Boolean(match))
      .filter(
        ([, key, value]) =>
          secretish.test(key) &&
          !notActuallySecrets.has(key) &&
          value.trim() !== '',
      )
      .map(([, key]) => key);
    expect(offenders).toEqual([]);
  });
});
