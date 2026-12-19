import { describe, expect, it } from 'vitest';
import { parseJsonColumn } from '../../src/db/jsonColumn.js';

describe('parseJsonColumn', () => {
  it('parses valid JSON array strings', () => {
    expect(parseJsonColumn('[]')).toEqual([]);
    expect(parseJsonColumn('["a","b","c"]')).toEqual(['a', 'b', 'c']);
    expect(parseJsonColumn('[{"id":1,"name":"app.dmg"}]')).toEqual([{ id: 1, name: 'app.dmg' }]);
    expect(parseJsonColumn('[1, true, null, "x"]')).toEqual([1, true, null, 'x']);
  });

  it('returns an empty array for non-string values', () => {
    expect(parseJsonColumn(null)).toEqual([]);
    expect(parseJsonColumn(undefined)).toEqual([]);
    expect(parseJsonColumn(42)).toEqual([]);
    expect(parseJsonColumn(true)).toEqual([]);
    expect(parseJsonColumn({ a: 1 })).toEqual([]);
    expect(parseJsonColumn(['already-an-array'])).toEqual([]);
  });

  it('returns an empty array for empty or malformed JSON strings', () => {
    expect(parseJsonColumn('')).toEqual([]);
    expect(parseJsonColumn('   ')).toEqual([]);
    expect(parseJsonColumn('{invalid')).toEqual([]);
    expect(parseJsonColumn('[1, 2,')).toEqual([]);
  });

  it('returns an empty array for valid JSON that is not an array', () => {
    expect(parseJsonColumn('{}')).toEqual([]);
    expect(parseJsonColumn('{"key":"value"}')).toEqual([]);
    expect(parseJsonColumn('null')).toEqual([]);
    expect(parseJsonColumn('123')).toEqual([]);
    expect(parseJsonColumn('true')).toEqual([]);
    expect(parseJsonColumn('"hello"')).toEqual([]);
  });
});
