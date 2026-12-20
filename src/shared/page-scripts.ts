import {
  array,
  type InferOutput,
  literal,
  number,
  object,
  picklist,
  string,
  variant,
} from 'valibot';

export const PAGE_SCRIPTS_PORT = 'page-scripts';

const identity = {
  id: string(),
  name: string(),
  fileName: string(),
  at: number(),
};

export const PAGE_SCRIPT_UPDATE = variant('phase', [
  object({ ...identity, phase: literal('started') }),
  object({ id: string(), phase: picklist(['finished', 'failed']) }),
]);

const PAGE_SCRIPT = object({
  ...identity,
  phase: picklist(['started', 'finished', 'failed']),
});

export const PAGE_SCRIPTS = array(PAGE_SCRIPT);
export type PageScript = InferOutput<typeof PAGE_SCRIPT>;
export type PageScriptUpdate = InferOutput<typeof PAGE_SCRIPT_UPDATE>;
