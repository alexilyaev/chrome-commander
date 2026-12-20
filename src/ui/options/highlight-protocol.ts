import {
  array,
  type InferOutput,
  number,
  object,
  picklist,
  string,
  tuple,
} from 'valibot';

export const HIGHLIGHT_REQUEST = object({
  id: string(),
  revision: number(),
  source: string(),
});

const TOKEN = tuple([
  number(),
  number(),
  picklist([
    'keyword',
    'string',
    'literal',
    'type',
    'call',
    'name',
    'property',
    'comment',
  ]),
]);

export type Token = InferOutput<typeof TOKEN>;

export const HIGHLIGHT_RESULT = object({
  id: string(),
  revision: number(),
  tokens: array(TOKEN),
});
