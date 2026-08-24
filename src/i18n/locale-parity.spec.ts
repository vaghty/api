import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * CI's only defense against "added an errors/sms/validation key in one
 * language and forgot the other" — without this, a missing translation only
 * surfaces when a real user hits that exact code path in that exact language.
 */
const I18N_DIR = __dirname;

function loadNamespace(
  lang: string,
  namespace: string,
): Record<string, string> {
  const raw = readFileSync(join(I18N_DIR, lang, `${namespace}.json`), 'utf8');
  return JSON.parse(raw) as Record<string, string>;
}

/** Namespace list is derived from en/ so a newly added file is covered automatically. */
function listNamespaces(): string[] {
  return readdirSync(join(I18N_DIR, 'en'))
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''))
    .sort();
}

/** Extracts the set of {placeholder} tokens used inside a message string. */
function placeholders(message: string): Set<string> {
  return new Set(Array.from(message.matchAll(/\{([^}]+)\}/g), (m) => m[1]));
}

describe('i18n locale parity (en <-> fa)', () => {
  const namespaces = listNamespaces();

  it('finds all five expected namespaces', () => {
    expect(namespaces).toEqual([
      'common',
      'errors',
      'leads',
      'sms',
      'validation',
    ]);
  });

  it.each(namespaces)(
    '%s.json has identical keys in en and fa',
    (namespace) => {
      const en = loadNamespace('en', namespace);
      const fa = loadNamespace('fa', namespace);
      expect(Object.keys(fa).sort()).toEqual(Object.keys(en).sort());
    },
  );

  it.each(namespaces)(
    '%s.json has identical {placeholders} per key across en/fa',
    (namespace) => {
      const en = loadNamespace('en', namespace);
      const fa = loadNamespace('fa', namespace);
      for (const key of Object.keys(en)) {
        if (!(key in fa)) continue; // already reported by the key-parity test above
        expect(placeholders(fa[key])).toEqual(placeholders(en[key]));
      }
    },
  );
});
