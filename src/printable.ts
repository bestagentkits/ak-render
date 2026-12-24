/**
 * Text from a spec can reach a message, and a terminal obeys the control
 * characters in it. Each one except the newline and the tab is written as its
 * `\uXXXX` escape, which a JSON string reads back unchanged.
 */
export function printable(text: string): string {
  return text.replace(
    /(?![\n\t])\p{Cc}/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * Serialised JSON with DEL and the C1 controls, which `JSON.stringify` leaves
 * raw, written as escapes. Both occur only inside strings, so the value parsed
 * from it is the same.
 */
export function printableJson(json: string): string {
  return json.replace(
    /[\u007f-\u009f]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
