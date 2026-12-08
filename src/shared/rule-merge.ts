import type { Rule } from './rule-schema';
import { sameValue } from './same-value';

/**
 * A rule the two sides disagree on, and nothing tells which one to keep. A
 * side that deleted the rule holds null.
 */
export interface RuleConflict {
  id: string;
  local: Rule | null;
  remote: Rule | null;
}

export type MergeEntry =
  { kind: 'rule'; rule: Rule } | { kind: 'conflict'; conflict: RuleConflict };

export type ConflictChoice = 'local' | 'remote';

export interface MergePlan {
  entries: MergeEntry[];
  conflicts: RuleConflict[];
}

function sameRule(first: Rule | null, second: Rule | null): boolean {
  return sameValue(first, second);
}

function withoutId(rule: Rule): Omit<Rule, 'id'> {
  const { id: _id, ...rest } = rule;

  return rest;
}

/**
 * A local rule that matches a remote one in everything but its id is taken to
 * be that rule. Export and import give rules new ids, so two profiles that
 * shared rules that way would otherwise end up with each rule twice.
 */
function adoptRemoteIds(local: Rule[], remote: Rule[]): Rule[] {
  const localIds = new Set(local.map((rule) => rule.id));
  const unclaimed = remote.filter((rule) => !localIds.has(rule.id));

  return local.map((rule) => {
    if (remote.some((candidate) => candidate.id === rule.id)) {
      return rule;
    }

    const index = unclaimed.findIndex((candidate) =>
      sameValue(withoutId(candidate), withoutId(rule)),
    );
    const twin = unclaimed[index];

    if (!twin) {
      return rule;
    }

    unclaimed.splice(index, 1);

    return { ...rule, id: twin.id };
  });
}

/** Remote order first, then the rules only this side has, in its own order. */
function mergeOrder(local: Rule[], remote: Rule[]): string[] {
  const ids = remote.map((rule) => rule.id);
  const seen = new Set(ids);

  for (const rule of local) {
    if (!seen.has(rule.id)) {
      seen.add(rule.id);
      ids.push(rule.id);
    }
  }

  return ids;
}

function asPlan(rules: Rule[]): MergePlan {
  return {
    entries: rules.map((rule) => ({ kind: 'rule', rule })),
    conflicts: [],
  };
}

function byId(rules: Rule[]): Map<string, Rule> {
  return new Map(rules.map((rule) => [rule.id, rule]));
}

/**
 * Combine this profile's rules with the file's.
 *
 * With a `base`, the rules as both sides last agreed on them, a rule only one
 * side changed, added or deleted takes that side's version. Without one, as
 * when a file is first linked, rules only one side has are kept, and a rule
 * both have in different versions is a conflict. Either way, two sides that
 * hold the same version agree.
 */
export function planMerge(
  base: Rule[] | null,
  localRules: Rule[],
  remote: Rule[],
): MergePlan {
  // Only one side moved on: take it whole, so a change of order survives too.
  if (base !== null && sameValue(remote, base)) {
    return asPlan(localRules);
  }

  if (base !== null && sameValue(localRules, base)) {
    return asPlan(remote);
  }

  const local = base === null ? adoptRemoteIds(localRules, remote) : localRules;
  const baseById = byId(base ?? []);
  const localById = byId(local);
  const remoteById = byId(remote);
  const entries: MergeEntry[] = [];
  const conflicts: RuleConflict[] = [];

  for (const id of mergeOrder(local, remote)) {
    const mine = localById.get(id) ?? null;
    const theirs = remoteById.get(id) ?? null;
    let kept: Rule | null | undefined;

    if (sameRule(mine, theirs)) {
      kept = mine;
    } else if (base === null) {
      if (mine === null) {
        kept = theirs;
      } else if (theirs === null) {
        kept = mine;
      }
    } else {
      const original = baseById.get(id) ?? null;

      if (sameRule(mine, original)) {
        kept = theirs;
      } else if (sameRule(theirs, original)) {
        kept = mine;
      }
    }

    if (kept === undefined) {
      const conflict = { id, local: mine, remote: theirs };

      conflicts.push(conflict);
      entries.push({ kind: 'conflict', conflict });
    } else if (kept !== null) {
      entries.push({ kind: 'rule', rule: kept });
    }
  }

  return { entries, conflicts };
}

/** The merged rules, with each conflict settled by `choices` (local by default). */
export function applyMerge(
  plan: MergePlan,
  choices: ReadonlyMap<string, ConflictChoice> = new Map(),
): Rule[] {
  return plan.entries.flatMap((entry) => {
    if (entry.kind === 'rule') {
      return [entry.rule];
    }

    const { conflict } = entry;
    const chosen =
      choices.get(conflict.id) === 'remote' ? conflict.remote : conflict.local;

    return chosen === null ? [] : [chosen];
  });
}
