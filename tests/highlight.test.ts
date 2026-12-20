import { describe, expect, test } from 'bun:test';
import { parse } from 'valibot';
import { HIGHLIGHT_RESULT } from '../src/ui/options/highlight-protocol';
import { highlightTokens } from '../src/ui/options/highlight-tokens';

function colors(source: string) {
  const { tokens } = parse(HIGHLIGHT_RESULT, {
    id: 'preview',
    revision: 1,
    tokens: highlightTokens(source),
  });

  return tokens.map(([from, to, color]) => [source.slice(from, to), color]);
}

describe('script preview tokens', () => {
  test('preserves offsets across Unicode, CRLF, templates and HTML-like text', () => {
    const source =
      '// 🌍\r\nexport const metadata = { name: "<b>literal</b>" };\ncc.addStyle(`#banner { opacity: 0 }`);';

    expect(colors(source)).toEqual([
      ['// 🌍\r', 'comment'],
      ['export', 'keyword'],
      ['const', 'keyword'],
      ['metadata', 'name'],
      ['name', 'property'],
      ['"<b>literal</b>"', 'string'],
      ['addStyle', 'call'],
      ['`#banner { opacity: 0 }`', 'string'],
    ]);
  });

  test('recognizes types in the original TypeScript', () => {
    const tokens = colors('const count: number = 123;');

    expect(tokens).toContainEqual(['number', 'type']);
    expect(tokens).toContainEqual(['123', 'literal']);
  });

  test('keeps dense files in plain text', () => {
    expect(highlightTokens('1;'.repeat(8001))).toEqual([]);
  });
});
