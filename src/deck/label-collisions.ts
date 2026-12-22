/**
 * The one rule for chart value labels, used by the web deck and the PowerPoint
 * export: a label that would pass a side of the chart or print over one already
 * placed is left out.
 */

/** Returns whether the label fits, and if so takes its place. */
export function labelPlacer(
  size: number,
  width: number,
): (centre: number, baseline: number, textWidth: number) => boolean {
  const placed: { left: number; right: number; y: number }[] = [];
  return (centre, baseline, textWidth) => {
    const box = { left: centre - textWidth / 2, right: centre + textWidth / 2, y: baseline };
    const clash =
      box.left < 0 ||
      box.right > width ||
      placed.some(
        (o) => box.left < o.right + 2 && box.right > o.left - 2 && Math.abs(box.y - o.y) < size,
      );
    if (!clash) placed.push(box);
    return !clash;
  };
}
