import type { ResolvedScene, SceneItem } from '../render/resolved.js';

/** Scene items in paint order, back to front, without the hidden ones. */
export function paintOrder(scene: ResolvedScene): SceneItem[] {
  const out: SceneItem[] = [];
  const stack = [...scene.roots].reverse();
  while (stack.length > 0) {
    const item = scene.items.get(stack.pop() as string);
    if (!item || item.shown.hidden) continue;
    out.push(item);
    for (let at = item.shown.children.length - 1; at >= 0; at -= 1)
      stack.push(item.shown.children[at] as string);
  }
  return out;
}
