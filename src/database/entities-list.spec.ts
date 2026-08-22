import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { entities } from './entities';

/**
 * `src/database/entities.ts` is a hand-maintained list, and TypeORM does not
 * complain about an entity missing from it. The failure surfaces at RUNTIME,
 * on the first query, as `EntityMetadataNotFoundError: No metadata for "X" was
 * found` — a 500 on a live endpoint, long after the code that introduced it
 * passed review, type-checking and the entire unit suite.
 *
 * That is precisely what happened when `Review` was added: every test passed,
 * the build was clean, and the public profile endpoint 500'd on the first real
 * request. This asserts the list is complete, the same way
 * `migrations-list.spec.ts` guards its neighbour.
 */
describe('the entity registry', () => {
  /** Every `@Entity()`-decorated class under src/modules. */
  function discoverEntityClassNames(dir: string): string[] {
    const found: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        found.push(...discoverEntityClassNames(full));
        continue;
      }
      if (!name.endsWith('.entity.ts')) continue;

      const source = readFileSync(full, 'utf-8');
      // Split on the decorator and take the next exported class in each
      // segment. Deliberately not one big regex: real entities carry
      // multi-line @Index/@Check decorators between @Entity() and the class,
      // and matching balanced parens inside a @Check string is not something
      // a regex should be asked to do.
      const segments = source.split('@Entity(');
      for (const segment of segments.slice(1)) {
        const match = /export class (\w+)/.exec(segment);
        if (match) found.push(match[1]);
      }
    }
    return found;
  }

  const discovered = discoverEntityClassNames(
    join(__dirname, '..', 'modules'),
  ).sort();

  const registered = entities.map((entity) => entity.name).sort();

  /**
   * Entities that exist on disk and are deliberately NOT registered.
   *
   * `HoldEvent` has an entity class and a repository, and neither is reachable:
   * no migration ever created a `hold_events` table, `HoldEventRepository` is
   * not provided by any module, and nothing injects it. It is leftover scaffolding
   * from the hold-logging idea in final-product §16.5.
   *
   * Registering it would be worse than leaving it out — TypeORM would happily
   * take the metadata and the first query would fail on a missing table. So it
   * stays out, and it is named here so the omission is a recorded decision
   * rather than the same oversight this file exists to catch.
   *
   * Adding a name to this list should require a reason as specific as that one.
   */
  const DELIBERATELY_UNREGISTERED = ['HoldEvent'];

  it('finds entity classes to check, so a broken scan cannot pass vacuously', () => {
    expect(discovered.length).toBeGreaterThan(20);
  });

  it('registers every @Entity class on disk', () => {
    const missing = discovered.filter(
      (name) =>
        !registered.includes(name) &&
        !DELIBERATELY_UNREGISTERED.includes(name),
    );
    expect(missing).toEqual([]);
  });

  it('keeps the unregistered list honest — every name on it still exists', () => {
    // Otherwise the list becomes a place stale names accumulate, and the next
    // real omission hides behind one of them.
    const stale = DELIBERATELY_UNREGISTERED.filter(
      (name) => !discovered.includes(name),
    );
    expect(stale).toEqual([]);
  });

  it('registers nothing that no longer exists', () => {
    const extra = registered.filter((name) => !discovered.includes(name));
    expect(extra).toEqual([]);
  });

  it('registers each entity exactly once', () => {
    const duplicates = registered.filter(
      (name, index) => registered.indexOf(name) !== index,
    );
    expect(duplicates).toEqual([]);
  });
});
