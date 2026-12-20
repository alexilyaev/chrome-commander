import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { parser } from '@lezer/javascript';

const typescriptParser = parser.configure({ dialect: 'ts' });
const palette = tagHighlighter([
  { tag: tags.keyword, class: 'keyword' },
  { tag: [tags.string, tags.regexp], class: 'string' },
  { tag: [tags.literal, tags.escape, tags.self], class: 'literal' },
  { tag: [tags.typeName, tags.className], class: 'type' },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    class: 'call',
  },
  { tag: tags.definition(tags.variableName), class: 'name' },
  { tag: tags.propertyName, class: 'property' },
  { tag: tags.comment, class: 'comment' },
]);

// Limit the number of ranges Chrome has to paint for dense or minified files.
const MAX_TOKENS = 8000;

export function highlightTokens(source: string) {
  const tree = typescriptParser.parse(source);
  const tokens: [number, number, string][] = [];

  highlightTree(tree, palette, (from, to, color) => {
    if (tokens.length <= MAX_TOKENS) {
      tokens.push([from, to, color]);
    }
  });

  return tokens.length > MAX_TOKENS ? [] : tokens;
}
