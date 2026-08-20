import { returnedRows } from './raw-result.util';

describe('returnedRows', () => {
  it('passes through the INSERT ... RETURNING shape', () => {
    expect(returnedRows([{ id: 'a' }])).toEqual([{ id: 'a' }]);
  });

  it('unwraps the UPDATE ... RETURNING shape', () => {
    // The bug this exists to prevent: `.length` on the outer array is 2,
    // so a guard checking `=== 1` would never fire.
    expect(returnedRows([[{ id: 'a' }], 1])).toEqual([{ id: 'a' }]);
  });

  it('reports no rows when an UPDATE matched nothing', () => {
    expect(returnedRows([[], 0])).toEqual([]);
  });

  it('handles an empty INSERT result (ON CONFLICT DO NOTHING)', () => {
    expect(returnedRows([])).toEqual([]);
  });

  it('does not mistake two genuine rows for the wrapped shape', () => {
    // Two row objects, not [rows, count] — the second element is not a number.
    expect(returnedRows([{ id: 'a' }, { id: 'b' }])).toEqual([
      { id: 'a' },
      { id: 'b' },
    ]);
  });

  it('returns nothing for a non-array result', () => {
    expect(returnedRows(undefined)).toEqual([]);
    expect(returnedRows(null)).toEqual([]);
  });
});
