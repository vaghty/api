import { parseDurationToMs } from './duration.util';

describe('parseDurationToMs', () => {
  it.each([
    ['45s', 45_000],
    ['15m', 900_000],
    ['2h', 7_200_000],
    ['30d', 2_592_000_000],
    ['0s', 0],
  ] as const)('%s -> %d ms', (input, expectedMs) => {
    expect(parseDurationToMs(input)).toBe(expectedMs);
  });

  it('tolerates surrounding whitespace', () => {
    expect(parseDurationToMs('  15m  ')).toBe(900_000);
  });

  it.each([
    'garbage',
    '15',
    '15x',
    '',
    '-5m',
    '15 m',
    '15.5m',
  ])('rejects unsupported input %j', (input) => {
    expect(() => parseDurationToMs(input)).toThrow(/unsupported duration/);
  });
});
