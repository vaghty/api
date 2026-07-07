/**
 * The explicit list of every TypeORM entity in the app, used by both the app
 * DataSource (app.module.ts) and the CLI DataSource (data-source.ts). Keeping
 * this list explicit rather than glob-based means a new entity that isn't
 * added here fails at compile time instead of silently missing from
 * migrations.
 *
 * Populated in Phase 1 once the entity classes exist under src/modules/**.
 */
export const entities = [];
