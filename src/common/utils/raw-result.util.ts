/**
 * Normalises the raw result of a `RETURNING` query run through
 * `EntityManager.query()`.
 *
 * TypeORM hands back the driver's result unchanged, and the Postgres driver's
 * shape depends on the statement:
 *
 *   INSERT ... RETURNING  →  rows
 *   UPDATE ... RETURNING  →  [rows, affectedCount]
 *   DELETE ... RETURNING  →  [rows, affectedCount]
 *
 * Reading `.length` off the second form silently yields 2 no matter whether
 * anything matched. That is not a cosmetic difference: a conditional
 * compare-and-set UPDATE guarded by `affected === 1` would report failure on
 * every call, and a compare-and-set that always fails means every guarded
 * wallet debit is rejected. Unit tests that mock the repository cannot see
 * this — only a real database can.
 *
 * Keeping the quirk in one documented place is cheaper than remembering it at
 * each call site.
 */
export function returnedRows<T>(result: unknown): T[] {
  if (!Array.isArray(result)) {
    return [];
  }
  // The `[rows, affectedCount]` form: first element is itself the row array.
  if (
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  ) {
    return result[0] as T[];
  }
  return result as T[];
}
