import {
  array,
  boolean,
  type InferOutput,
  integer,
  literal,
  maxLength,
  minLength,
  minValue,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
  variant,
} from 'valibot';
import { MAX_RUN_STEPS, RUN_STEP_SCHEMA } from './storage';

const RUN_ID = pipe(string(), minLength(1));

/**
 * Content script → service worker.
 *
 * A tab action names the rule and a position inside its actions. The service
 * worker reads the actions from its own copy of the rules, so a message can
 * never ask for a navigation that no saved rule contains. Both messages carry
 * the id of the run they belong to, which ties their steps into one log entry.
 */
export const MESSAGE_SCHEMA = variant('type', [
  object({
    type: literal('tab-action'),
    ruleId: string(),
    runId: RUN_ID,
    actionIndex: pipe(number(), integer(), minValue(0)),
  }),
  object({
    type: literal('run-log'),
    ruleId: string(),
    runId: RUN_ID,
    steps: pipe(array(RUN_STEP_SCHEMA), maxLength(MAX_RUN_STEPS)),
    // Present on the message that ends the run.
    outcome: optional(picklist(['fired', 'failed'])),
  }),
]);

export const ACTION_RESULT_SCHEMA = object({
  ok: boolean(),
  error: optional(string(), ''),
});

/** Service worker → content script: show or clear a close-tab countdown. */
export const CLOSE_COUNTDOWN_MESSAGE_SCHEMA = object({
  type: literal('close-countdown'),
  id: RUN_ID,
  ruleId: string(),
  closeAt: nullable(number()),
});

export type Message = InferOutput<typeof MESSAGE_SCHEMA>;
export type TabActionMessage = Extract<Message, { type: 'tab-action' }>;
export type RunLogMessage = Extract<Message, { type: 'run-log' }>;
export type RunEnding = NonNullable<RunLogMessage['outcome']>;
export type ActionResult = InferOutput<typeof ACTION_RESULT_SCHEMA>;
export type CloseCountdownMessage = InferOutput<
  typeof CLOSE_COUNTDOWN_MESSAGE_SCHEMA
>;

export const ACTION_OK: ActionResult = { ok: true, error: '' };

export function actionFailed(error: string): ActionResult {
  return { ok: false, error };
}
