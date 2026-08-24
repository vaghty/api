/**
 * Export the OpenAPI document and generate both frontends' API types.
 *
 * WHY THIS EXISTS
 * ---------------
 * The single most expensive defect in this project was contract drift: the
 * `reservations` table grew `deposit_rial`, `guarantee_fee_rial`,
 * `remainder_rial` and `commission_applies` during F0–F12, while both
 * frontends kept coding against hand-written types describing the *previous*
 * money model. Nothing failed loudly. The apps simply could not render a
 * deposit, because nobody had told them one existed.
 *
 * Hand-written types cannot detect that. Generated ones cannot avoid detecting
 * it: regenerate, and either the app compiles against the real contract or
 * `tsc` says exactly which field moved.
 *
 * WHY NOT `openapi-typescript`
 * ---------------------------
 * It emits a `paths`/`components` index type, so every call site becomes
 * `components['schemas']['ReservationDetailResponse']`. Both apps already use
 * domain-named interfaces (`Provider`, `Reservation`, `PlatformConfig`), and
 * the frontends' locked dependency discipline is a house rule worth respecting
 * even for a devDependency. This generator emits interfaces named exactly like
 * the DTO classes — a drop-in for what is there today, and no new package.
 *
 * It reads `components.schemas` only. Path/operation typing is deliberately out
 * of scope: the apps' `api/` modules already own URL construction, and
 * generating that too would replace working code rather than protect it.
 *
 * Usage:  yarn openapi          writes openapi.json + every frontend's generated types
 *         yarn openapi --check  regenerates in memory and fails if anything differs
 *                               (the CI form — proves the checked-in types match)
 */
import 'reflect-metadata';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { SwaggerModule } from '@nestjs/swagger';
// Imported from dist/, NOT src/, and this is load-bearing.
//
// `nest-cli.json` enables the "@nestjs/swagger" CLI plugin, which is a
// COMPILE-TIME transformer: it derives @ApiProperty metadata from TypeScript
// types and infers each handler's response type from its return signature.
// ts-node does not apply it. Running this export against src/ therefore
// produced 38 schemas and silently omitted every response DTO that relies on
// inference — including QuoteResponse, CancellationPreviewResponse and the
// whole reservation money block, i.e. exactly the contract this pipeline
// exists to publish. Reading dist/ means the generator sees the same document
// the running server serves.
//
// `yarn openapi` builds first; the guard below catches a stale or absent dist.
import { AppModule } from '../../dist/app.module';
import { buildSwaggerConfig } from '../../dist/swagger.config';

const CHECK = process.argv.includes('--check');
const API_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(API_ROOT, '..');

const TARGETS = [
  join(REPO_ROOT, 'customers/src/api/generated.ts'),
  join(REPO_ROOT, 'providers/src/api/generated.ts'),
  // The admin app, scaffolded on Day 4. Added to the SAME list rather than
  // given its own generation step, so `yarn openapi:check` fails when any one
  // of the three drifts — a third frontend that had to remember to regenerate
  // itself would be the one that silently went stale.
  join(REPO_ROOT, 'admin/src/api/generated.ts'),
];

// ── OpenAPI schema shapes (only what this generator reads) ─────────────────
interface Schema {
  type?: string;
  format?: string;
  nullable?: boolean;
  enum?: unknown[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  allOf?: Schema[];
  oneOf?: Schema[];
  anyOf?: Schema[];
  description?: string;
  $ref?: string;
}

const refName = (ref: string): string => ref.split('/').pop() as string;

/** Map one property schema to a TypeScript type expression. */
function toTsType(schema: Schema): string {
  if (schema.$ref) return refName(schema.$ref);

  // A discriminated response — e.g. the reservation money block, which is the
  // client-safe shape for a client and the wider provider shape otherwise.
  if (schema.oneOf?.length || schema.anyOf?.length) {
    const members = (schema.oneOf ?? schema.anyOf ?? []).map(toTsType);
    if (members.length) return Array.from(new Set(members)).join(' | ');
  }

  if (schema.allOf?.length) {
    // Nest emits `allOf: [{$ref}]` for a nested DTO, and
    // `allOf: [{$ref}, {...}]` for one with extra inline constraints. The ref
    // is the type; the inline part only ever narrows it.
    const refs = schema.allOf.filter((s) => s.$ref).map((s) => toTsType(s));
    if (refs.length) return refs.join(' & ');
  }

  if (schema.enum?.length) {
    return schema.enum
      .map((v) => (typeof v === 'string' ? `'${v}'` : String(v)))
      .join(' | ');
  }

  // A `Date` property surfaces as {type:'object'} when the plugin has not run,
  // and as {type:'string',format:'date-time'} when it has. Map the format
  // first so an instant is a string either way — JSON.parse never yields a
  // Date, and both apps parse instants at the edge.
  if (schema.format === 'date-time' || schema.format === 'date') return 'string';

  switch (schema.type) {
    case 'array':
      return `${schema.items ? toTsType(schema.items) : 'unknown'}[]`;
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'string':
      // date-time crosses the wire as an ISO string. Typing it as `string`
      // rather than `Date` is the honest shape: `JSON.parse` never produces a
      // Date, and both apps already parse instants at the edge.
      return 'string';
    case 'object':
      return 'Record<string, unknown>';
    default:
      return 'unknown';
  }
}

/** Wrap a multi-line description as a JSDoc block at the given indent. */
function jsdoc(description: string | undefined, indent: string): string {
  if (!description) return '';
  const lines = description.trim().split('\n');
  if (lines.length === 1 && lines[0].length + indent.length < 76) {
    return `${indent}/** ${lines[0]} */\n`;
  }
  return (
    `${indent}/**\n` +
    lines.map((l) => `${indent} * ${l}`).join('\n') +
    `\n${indent} */\n`
  );
}

function renderInterface(name: string, schema: Schema): string {
  const required = new Set(schema.required ?? []);
  const props = Object.entries(schema.properties ?? {});

  let out = jsdoc(schema.description, '');
  out += `export interface ${name} {\n`;
  for (const [prop, propSchema] of props) {
    out += jsdoc(propSchema.description, '  ');
    const optional = required.has(prop) ? '' : '?';
    const nullable = propSchema.nullable ? ' | null' : '';
    out += `  ${prop}${optional}: ${toTsType(propSchema)}${nullable};\n`;
  }
  out += '}\n';
  return out;
}

function renderFile(schemas: Record<string, Schema>): string {
  const header = `/**
 * GENERATED FILE — DO NOT EDIT.
 *
 * Produced from the API's OpenAPI document by \`yarn openapi\` in \`api/\`.
 * Regenerate after any DTO change; \`yarn openapi --check\` fails CI when this
 * file no longer matches the live contract.
 *
 * This file exists because hand-written mirrors of the API drifted two
 * generations behind the data model without anything failing — the frontends
 * could not render a deposit because nothing had told them deposits existed.
 * A generated file turns that class of bug into a compile error.
 */

/* eslint-disable */
`;

  const names = Object.keys(schemas).sort();
  const body = names
    .map((name) => renderInterface(name, schemas[name]))
    .join('\n');

  return `${header}\n${body}`;
}

async function main(): Promise<void> {
  if (!existsSync(join(API_ROOT, 'dist/app.module.js'))) {
    console.error(
      'dist/ is missing. Run `yarn build` first — this export reads the ' +
        'compiled output so the @nestjs/swagger CLI plugin has actually run.',
    );
    process.exit(1);
  }

  // `create` without listening: building the document needs the full DI graph
  // and the route metadata, but nothing needs to bind a port.
  //
  // The adapter is explicit because this app has no Express driver installed —
  // NestFactory.create without one falls back to Express and fails at boot.
  const app = await NestFactory.create(AppModule, new FastifyAdapter(), {
    logger: false,
  });
  app.setGlobalPrefix('api');
  // Mirrors main.ts, and this line is why it must. Without it every path in
  // the emitted document was `/api/…` while the running service answers only
  // on `/api/v1/…` — 101 paths, all of them wrong, in the file people read to
  // find out what the API looks like. Verified against the live service:
  // GET /api/health -> 404, GET /api/v1/health -> 200.
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
  await app.close();

  const schemas = (document.components?.schemas ?? {}) as Record<string, Schema>;
  const rendered = renderFile(schemas);
  const openapiJson = `${JSON.stringify(document, null, 2)}\n`;
  const openapiPath = join(API_ROOT, 'openapi.json');

  const files: Array<{ path: string; content: string }> = [
    { path: openapiPath, content: openapiJson },
    ...TARGETS.map((path) => ({ path, content: rendered })),
  ];

  if (CHECK) {
    const stale = files.filter(
      (f) => !existsSync(f.path) || readFileSync(f.path, 'utf8') !== f.content,
    );
    if (stale.length > 0) {
      console.error('❌ generated API types are out of date:');
      for (const f of stale) console.error(`   ${f.path}`);
      console.error('\nRun `yarn openapi` in api/ and commit the result.');
      process.exit(1);
    }
    console.log(
      `✅ generated types match the live contract (${Object.keys(schemas).length} schemas)`,
    );
    return;
  }

  for (const f of files) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.content, 'utf8');
    console.log(`  wrote ${f.path}`);
  }
  console.log(
    `✅ ${Object.keys(schemas).length} schemas exported to openapi.json and ${TARGETS.length} frontends`,
  );
}

main()
  .then(() => {
    // BullMQ's workers and the TypeORM pool keep handles open past
    // app.close(), so without this the script hangs after doing its job.
    process.exit(0);
  })
  .catch((err) => {
    console.error('openapi export failed:', err);
    process.exit(1);
  });
