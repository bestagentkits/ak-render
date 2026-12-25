/** Hard bounds of the agent commands. Past one, the call is refused or the list is cut. */
export const CANVAS_AGENT_LIMITS = {
  /** Characters of one call's arguments as JSON. */
  argumentChars: 256 * 1024,
  /** Bytes of one reply. */
  replyBytes: 48 * 1024,
  pageDefault: 50,
  pageMax: 200,
  /** Layers read in full by one call. */
  fullNodes: 20,
  ops: 100,
  variants: 8,
  /** Layers or tokens one grant names. */
  grantEntries: 200,
  rejections: 20,
  /** Bytes of a grant command that a refusal prints for a person to run. */
  grantCommandBytes: 4096,
  diffEntries: 40,
  nameChars: 80,
  valueChars: 120,
  keyChars: 128,
  /** Token modes a design may have when a token changes, each checked for locks. */
  modes: 64,
} as const;
