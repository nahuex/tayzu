/** A long chain, one entity at a time, must not hold the worker. The next sync goes on. */
export const MAX_PASSES = 10;

/** `attempt` gives what still waits for another one. It runs again while that gets shorter. */
export async function repeatWhileItHelps<Item>(
  items: readonly Item[],
  attempt: (items: readonly Item[]) => Promise<readonly Item[]>,
): Promise<readonly Item[]> {
  let waiting = items;
  for (let pass = 0; pass < MAX_PASSES && waiting.length > 0; pass += 1) {
    const left = await attempt(waiting);
    if (left.length === waiting.length) return left;
    waiting = left;
  }
  return waiting;
}
