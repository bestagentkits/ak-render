/** A refusal of the page bridge, with a code a program can act on. Browser-safe. */
export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}
