/**
 * Which new slide took the place of one that is gone: the only slide new
 * between two that stayed, where only one slide went. Anything less certain
 * pairs nothing. It never gives a slide an id; it only says where a locked
 * object of the old slide may still be.
 */

/** Old index to new index; an undefined id is a new slide. */
export function successors(
  before: readonly (string | undefined)[],
  after: readonly (string | undefined)[],
): Map<number, number> {
  const then = new Set(before);
  const now = new Set(after);
  const stayed = (id: string | undefined) => id !== undefined && then.has(id) && now.has(id);
  /** The unstayed slides of a list, by the slides that stayed around them. */
  const gaps = (ids: readonly (string | undefined)[]) => {
    const out = new Map<string, number[]>();
    let previous = '';
    let waiting: number[] = [];
    const close = (next: string) => {
      if (waiting.length > 0) out.set(`${previous} ${next}`, waiting);
      waiting = [];
      previous = next;
    };
    ids.forEach((id, i) => {
      if (stayed(id)) close(id as string);
      else waiting.push(i);
    });
    close('');
    return out;
  };
  const arrived = gaps(after);
  const out = new Map<number, number>();
  for (const [around, gone] of gaps(before)) {
    const came = arrived.get(around);
    if (gone.length === 1 && came?.length === 1) out.set(gone[0] as number, came[0] as number);
  }
  return out;
}
