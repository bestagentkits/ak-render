/**
 * In-page state sampling for QGP state coverage.
 *
 * `listPageStates` and `samplePageStates` are serialized by the browser driver
 * and run inside the audited page, so each is self-contained: no imports and
 * no module scope. They use only the page's own controls and the Web
 * Animations API; they never fetch.
 *
 * Animations are frozen, not raced: each animation in a motion block is
 * paused and seeked to a fixed time (start, middle, end), so a sample is the
 * same on every run. That is deterministic sampling of chosen instants, not a
 * proof of every frame in between.
 */

export interface PageStateCandidate {
  id: string;
  kind: 'tab' | 'disclosure' | 'dialog' | 'motion' | 'live';
  nodeId: string;
}

export interface PageStateSample {
  id: string;
  /** False when the state could not be reached; `reason` says why. */
  checked: boolean;
  reason?: string;
  /** The page scrolled sideways in this state. */
  overflow?: { scrollWidth: number; clientWidth: number };
  /** What should be visible in this state and was not. */
  hidden?: string;
  /** A dialog drawn outside the viewport. */
  clipped?: { left: number; right: number; width: number };
}

/** Every state the page offers, with ids the planner ranks. At most `limit` per kind. */
export function listPageStates(limit: number): PageStateCandidate[] {
  const out: PageStateCandidate[] = [];
  const counts = new Map<string, number>();
  /** Number `element` within its block, and list it unless `listed` is false or the kind is full. */
  const add = (kind: PageStateCandidate['kind'], element: Element, listed = true) => {
    const nodeId = element.closest('[data-ak-id]')?.getAttribute('data-ak-id');
    if (nodeId === null || nodeId === undefined) return;
    const key = `${kind}:${nodeId}`;
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    if (!listed || out.filter((state) => state.kind === kind).length >= limit) return;
    out.push({ id: `${kind}:${nodeId}#${index}`, kind, nodeId });
  };
  for (const list of Array.from(document.querySelectorAll('[role="tablist"]'))) {
    const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
    // The first tab is the state every other check already sees; count it so
    // ids match the IR's item index, but do not list it.
    for (const [index, tab] of tabs.entries()) add('tab', tab, index > 0);
  }
  for (const control of Array.from(
    document.querySelectorAll('details > summary, button[aria-expanded]:not([role="tab"])'),
  )) {
    if (control.closest('dialog') !== null) continue;
    add('disclosure', control);
  }
  for (const dialog of Array.from(document.querySelectorAll('dialog'))) {
    add('dialog', dialog);
  }
  for (const block of Array.from(document.querySelectorAll('[data-ak-motion]'))) {
    for (const phase of ['start', 'mid', 'end']) {
      const nodeId = block.closest('[data-ak-id]')?.getAttribute('data-ak-id');
      if (nodeId === null || nodeId === undefined) continue;
      out.push({ id: `motion:${nodeId}@${phase}`, kind: 'motion', nodeId });
    }
  }
  for (const scene of Array.from(document.querySelectorAll('[data-ak-3d-state]'))) {
    const nodeId = scene.closest('[data-ak-id]')?.getAttribute('data-ak-id');
    if (nodeId === null || nodeId === undefined) continue;
    out.push({ id: `live:${nodeId}@settled`, kind: 'live', nodeId });
  }
  return out;
}

/** Sample each named state once, within `timeMs`. States not reached are reported, never dropped. */
export async function samplePageStates(input: {
  ids: string[];
  timeMs: number;
}): Promise<PageStateSample[]> {
  const deadline = Date.now() + input.timeMs;
  const root = document.documentElement;
  const frames = () =>
    new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  const overflow = () =>
    root.scrollWidth > root.clientWidth + 1
      ? { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth }
      : undefined;
  const visible = (element: Element | null): boolean => {
    if (element === null) return false;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      box.width > 0 &&
      box.height > 0 &&
      style.visibility !== 'hidden' &&
      Number(style.opacity) > 0.05
    );
  };
  const blockOf = (nodeId: string): Element | null =>
    document.querySelector(`[data-ak-id="${CSS.escape(nodeId)}"]`);
  /** The `index`-th match of `selector` whose nearest block is `nodeId`. */
  const nth = (nodeId: string, selector: string, index: number): Element | null => {
    const all = Array.from(document.querySelectorAll(selector)).filter(
      (element) =>
        element.closest('[data-ak-id]')?.getAttribute('data-ak-id') === nodeId &&
        (selector.includes('dialog') || element.closest('dialog') === null),
    );
    return all[index] ?? null;
  };
  const settle = (scope: Element) => {
    for (const animation of scope.getAnimations({ subtree: true })) {
      const timing = animation.effect?.getComputedTiming();
      if (timing !== undefined && timing.endTime !== Number.POSITIVE_INFINITY) animation.finish();
    }
  };

  const sample = async (id: string): Promise<PageStateSample> => {
    const match =
      /^(tab|disclosure|dialog|motion|live):(.+?)(?:#(\d+)|@(start|mid|end|settled))$/u.exec(id);
    if (match === null) return { id, checked: false, reason: 'unknown-state' };
    const [, kind, nodeId = '', indexText, phase] = match;
    const index = Number(indexText ?? 0);
    const block = blockOf(nodeId);
    if (block === null) return { id, checked: false, reason: 'block-not-rendered' };

    if (kind === 'tab') {
      const tab = nth(nodeId, '[role="tab"]', index);
      if (!(tab instanceof HTMLElement) || !visible(tab))
        return { id, checked: false, reason: 'control-hidden' };
      const list = tab.closest('[role="tablist"]');
      const before = list?.querySelector('[role="tab"][aria-selected="true"]');
      tab.click();
      await frames();
      settle(block);
      const panelId = tab.getAttribute('aria-controls');
      const panel = panelId === null ? null : document.getElementById(panelId);
      const result: PageStateSample = { id, checked: true };
      const wide = overflow();
      if (wide !== undefined) result.overflow = wide;
      if (panel !== null && !visible(panel))
        result.hidden = 'the selected tab panel is not visible';
      if (before instanceof HTMLElement) before.click();
      await frames();
      return result;
    }
    if (kind === 'disclosure') {
      const control = nth(
        nodeId,
        'details > summary, button[aria-expanded]:not([role="tab"])',
        index,
      );
      if (!(control instanceof HTMLElement))
        return { id, checked: false, reason: 'control-missing' };
      const details =
        control.parentElement instanceof HTMLDetailsElement ? control.parentElement : null;
      const wasOpen =
        details !== null ? details.open : control.getAttribute('aria-expanded') === 'true';
      if (!wasOpen) {
        if (details !== null) details.open = true;
        else control.click();
      }
      await frames();
      settle(block);
      const result: PageStateSample = { id, checked: true };
      const wide = overflow();
      if (wide !== undefined) result.overflow = wide;
      if (!wasOpen) {
        if (details !== null) details.open = false;
        else control.click();
      }
      await frames();
      return result;
    }
    if (kind === 'dialog') {
      const dialog = nth(nodeId, 'dialog', index);
      if (!(dialog instanceof HTMLDialogElement))
        return { id, checked: false, reason: 'dialog-missing' };
      const wasOpen = dialog.open;
      if (!wasOpen) {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      }
      await frames();
      settle(dialog);
      const box = dialog.getBoundingClientRect();
      const result: PageStateSample = { id, checked: true };
      if (!visible(dialog)) result.hidden = 'the open dialog has no visible box';
      else if (box.left < -1 || box.right > window.innerWidth + 1) {
        result.clipped = {
          left: Math.round(box.left),
          right: Math.round(box.right),
          width: window.innerWidth,
        };
      }
      const wide = overflow();
      if (wide !== undefined) result.overflow = wide;
      if (!wasOpen) dialog.close();
      await frames();
      return result;
    }
    if (kind === 'live') {
      const scene = block.querySelector('[data-ak-3d-state]') ?? block;
      const pending = () =>
        ['static', 'loading'].includes(scene.getAttribute('data-ak-3d-state') ?? 'static');
      const until = Math.min(deadline, Date.now() + 3000);
      while (pending() && Date.now() < until) await new Promise((done) => setTimeout(done, 50));
      if (pending()) return { id, checked: false, reason: 'not-settled' };
      const result: PageStateSample = { id, checked: true };
      const wide = overflow();
      if (wide !== undefined) result.overflow = wide;
      if (!visible(block)) result.hidden = 'the settled live block has no visible box';
      return result;
    }
    // Motion: bring the block into view so its entrance starts, then freeze it.
    const motion = block.matches('[data-ak-motion]')
      ? block
      : block.querySelector('[data-ak-motion]');
    if (motion === null) return { id, checked: false, reason: 'no-motion-recipe' };
    motion.scrollIntoView({ block: 'center' });
    await frames();
    const all = motion.getAnimations({ subtree: true });
    const timed = all.filter((animation) => animation.timeline === document.timeline);
    if (timed.length === 0) {
      window.scrollTo(0, 0);
      return all.length > 0
        ? { id, checked: false, reason: 'scroll-timeline' }
        : { id, checked: true };
    }
    const fraction = phase === 'start' ? 0 : phase === 'mid' ? 0.5 : 1;
    for (const animation of timed) {
      animation.pause();
      const timing = animation.effect?.getComputedTiming();
      const delay = Number(timing?.delay ?? 0);
      const active = Number(timing?.activeDuration ?? 0);
      const span = Number.isFinite(active) ? active : Number(timing?.duration ?? 0);
      animation.currentTime = delay + Math.max(0, span * fraction - (fraction === 1 ? 1 : 0));
    }
    await frames();
    const result: PageStateSample = { id, checked: true };
    const wide = overflow();
    if (wide !== undefined) result.overflow = wide;
    if (phase === 'end' && !visible(motion))
      result.hidden = 'the block is still hidden at the end of its motion';
    for (const animation of timed) {
      const timing = animation.effect?.getComputedTiming();
      if (timing !== undefined && timing.endTime !== Number.POSITIVE_INFINITY) animation.finish();
      else animation.play();
    }
    window.scrollTo(0, 0);
    await frames();
    return result;
  };

  const out: PageStateSample[] = [];
  for (const id of input.ids) {
    if (Date.now() >= deadline) {
      out.push({ id, checked: false, reason: 'budget:time' });
      continue;
    }
    try {
      out.push(await sample(id));
    } catch (error) {
      out.push({ id, checked: false, reason: `error:${String(error).slice(0, 80)}` });
    }
  }
  return out;
}
