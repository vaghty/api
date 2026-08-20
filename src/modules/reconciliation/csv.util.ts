/**
 * Minimal RFC 4180 CSV writer.
 *
 * Hand-rolled rather than pulled from a package because the requirement is
 * one function and the failure mode of getting it wrong is small. The three
 * rules that matter: quote anything containing a delimiter, newline or
 * quote; escape a quote by doubling it; keep the column order stable.
 *
 * The leading-character guard is the non-obvious one. A cell beginning with
 * `=`, `+`, `-` or `@` is interpreted as a formula by Excel, which turns an
 * exported provider name into code that runs on the accountant's machine.
 * Prefixing a tab neutralises it while still displaying the original text.
 */
const NEEDS_QUOTING = /[",\r\n]/;
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function escapeCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  // Only primitives have a meaningful text form. An object would stringify
  // to '[object Object]', which is worse than useless in a finance export —
  // it silently hides a column the caller believed they were exporting, so
  // it becomes readable JSON instead.
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    text = value.toString();
  } else {
    text = JSON.stringify(value) ?? '';
  }
  if (FORMULA_PREFIX.test(text)) {
    text = `\t${text}`;
  }
  if (NEEDS_QUOTING.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(
  columns: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
): string {
  const lines = [columns.map(escapeCell).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => escapeCell(row[column])).join(','));
  }
  // Trailing newline: POSIX tools and Excel both prefer a terminated file.
  return `${lines.join('\r\n')}\r\n`;
}
