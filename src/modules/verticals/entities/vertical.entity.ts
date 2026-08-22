import { Entity, Column, Index, PrimaryColumn } from 'typeorm';
import { CreateDateColumn, UpdateDateColumn } from 'typeorm';

/**
 * A vertical — barbering, tattooing, makeup, and whatever the next market is.
 *
 * ── WHY THIS IS A TABLE AND NOT AN ENUM ───────────────────────────────────
 *
 * `02-dikidi-technical-teardown.md` §2.5 states the rule plainly: verticals
 * are configuration, not code, and any vertical that needs a code branch has
 * been modelled wrong. Until this table existed, `providers.category` was
 * pinned by a CHECK constraint listing four literals, so opening a fifth
 * market meant a migration, a redeploy, and a TS enum edit — three code
 * changes to express one business fact. It is now one INSERT.
 *
 * The `ProviderCategory` TS enum survives for the four slugs the code knows
 * by name (seed data, tests, the customers app's icon map). It is a
 * convenience over known rows, NOT the set of legal values — the column stays
 * `varchar` with an FK to this table, so the database's opinion about what a
 * vertical is comes from the data.
 *
 * ── WHY THE SLUG IS THE PRIMARY KEY ───────────────────────────────────────
 *
 * Every other table here extends BaseEntity and gets a UUID. This one does
 * not, deliberately: `providers.category` already holds the slug, in every
 * existing row, and is what `/public/search?vertical=` filters on. Giving
 * this table a surrogate key would mean either migrating that column to a
 * UUID (rewriting live rows to express nothing new) or carrying a UUID that
 * nothing ever joins on. The slug is already the natural key, is immutable by
 * convention, and is the value that appears in URLs.
 */
@Entity('verticals')
export class Vertical {
  /** Lowercase snake_case; matches `providers.category` exactly. */
  @PrimaryColumn({ type: 'varchar', length: 30 })
  slug: string;

  @Column({ type: 'varchar', length: 80 })
  nameEn: string;

  @Column({ type: 'varchar', length: 80 })
  nameFa: string;

  /**
   * Seed duration for a new service in this vertical, in minutes. A tattoo
   * session and a beard trim are not the same default, and encoding that as
   * `if (category === 'tattoo_artist')` somewhere in the services form is
   * precisely the code branch §2.5 forbids.
   */
  @Column({ type: 'int', default: 30 })
  defaultDurationMin: number;

  /**
   * An icon NAME, never a URL or an SVG path. The frontends own their own
   * icon sets; this is the key they look up, so a redesign is a frontend
   * change and not a data migration.
   */
  @Column({ type: 'varchar', length: 40, nullable: true })
  iconName: string | null;

  /** Display order in pickers and on the discovery page. Ties break on slug. */
  @Column({ type: 'int', default: 0 })
  sortOrder: number;

  /**
   * Soft retirement. A vertical with providers on it can never be deleted —
   * the FK forbids it, correctly — so withdrawing a market means hiding it
   * from pickers and search facets while the existing providers keep working.
   */
  @Index()
  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
