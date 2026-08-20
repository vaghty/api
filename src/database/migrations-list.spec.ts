import { readdirSync } from 'fs';
import { join } from 'path';
import { orderedMigrations } from './migrations';

/**
 * Guards the one thing about `orderedMigrations` that cannot be type-checked:
 * that it is COMPLETE. A migration file that exists but is missing from the
 * list would leave every integration test running against a schema older than
 * production — the failure mode this spec exists to prevent, having already
 * happened once (the list had stalled at three of seven).
 */
describe('orderedMigrations', () => {
  const files = readdirSync(join(__dirname, 'migrations'))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'))
    .sort();

  it('includes every migration file on disk', () => {
    expect(orderedMigrations).toHaveLength(files.length);
  });

  it('lists them in timestamp order, matching execution order', () => {
    const listedTimestamps = orderedMigrations.map((migration) => {
      const match = /(\d{13})$/.exec(migration.name);
      if (!match) {
        throw new Error(
          `${migration.name} does not end in a 13-digit timestamp`,
        );
      }
      return Number(match[1]);
    });
    expect(listedTimestamps).toEqual(
      [...listedTimestamps].sort((a, b) => a - b),
    );
  });

  it('matches the timestamps of the files on disk, one for one', () => {
    const fileTimestamps = files
      .map((name) => Number(name.split('-')[0]))
      .sort((a, b) => a - b);
    const listedTimestamps = orderedMigrations
      .map((migration) => Number(/(\d{13})$/.exec(migration.name)?.[1]))
      .sort((a, b) => a - b);
    expect(listedTimestamps).toEqual(fileTimestamps);
  });

  it('gives every migration a unique timestamp', () => {
    const timestamps = orderedMigrations.map(
      (migration) => /(\d{13})$/.exec(migration.name)?.[1],
    );
    expect(new Set(timestamps).size).toBe(timestamps.length);
  });
});
