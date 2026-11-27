import type { Condition } from '../../shared/rule-schema';

/**
 * Where a dragged row lands, as an index into the list once the row has been
 * taken out of it. `after` says whether the drop was below the middle of the
 * row it was dropped on.
 */
export function dropIndex(from: number, over: number, after: boolean): number {
  const target = after ? over + 1 : over;

  return from < target ? target - 1 : target;
}

/** Move the item at `from` so that it ends up at `to`. */
export function moveItem<T>(items: T[], from: number, to: number): void {
  const [moved] = items.splice(from, 1);

  if (moved !== undefined) {
    items.splice(to, 0, moved);
  }
}

/**
 * Reorder conditions. The AND and OR between rows stay where they are, so
 * the joins belong to the positions and only the tests move. Carrying a join
 * along with its row would turn `a OR b` into `b AND a` when the two swap.
 */
export function moveCondition(
  conditions: Condition[],
  from: number,
  to: number,
): void {
  const joins = conditions.map((condition) => condition.join);

  moveItem(conditions, from, to);

  for (const [index, condition] of conditions.entries()) {
    condition.join = joins[index] ?? 'and';
  }
}
