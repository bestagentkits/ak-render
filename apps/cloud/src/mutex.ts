/**
 * One-at-a-time execution inside a Durable Object instance.
 *
 * A Durable Object's input gate does not hold across an outgoing R2 or
 * Durable Object call, so two writes could otherwise both pass a
 * `baseRevision` check before either commits. Every mutating operation of the
 * document objects runs through one of these, so a check and its commit are
 * atomic per object. The platform runs exactly one instance per object id.
 */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    // Keep the chain alive whatever the task's outcome.
    this.tail = next.catch(() => undefined);
    return next;
  }
}
