/** Text direction, one rule for the web deck and the PowerPoint file. */

const RIGHT_TO_LEFT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\u200F]/u;

/** The direction of a paragraph is that of its first letter. */
export function isRightToLeft(text: string): boolean {
  const first = /[\p{L}\u200E\u200F]/u.exec(text)?.[0];
  return first !== undefined && RIGHT_TO_LEFT.test(first);
}
