/**
 * Where features plug into the Studio. Each feature is one object; the shell
 * asks every registered one, so a feature never edits the shell.
 */
import type { NodeRenderers } from '../../render/nodes.js';
import type { Point } from '../model/view.js';
import type { App } from './app.js';
import type { Stage } from './stage.js';

/** A press on the canvas, before the shell acts on it. */
export interface Press {
  event: PointerEvent;
  /** Canvas coordinates. */
  world: Point;
  /** The layer the shell would select. */
  target: string | undefined;
}

/** A drag in progress. Nothing is committed until `end`. */
export interface Gesture {
  move(world: Point, event: PointerEvent): void;
  end(event: PointerEvent): void;
  cancel(): void;
}

export interface Feature {
  id: string;
  /** Called once, when the canvas exists. */
  mount?(app: App, stage: Stage): void;
  /** A section of the properties panel, or `null` when it has nothing to say. */
  inspector?(app: App): HTMLElement | null;
  /** Drawn over the canvas, in screen coordinates. */
  overlay?(app: App, layer: SVGGElement): void;
  press?(app: App, press: Press): Gesture | undefined;
  /** Enter or a double click on a layer; `true` when the feature handled it. */
  open?(app: App, key: string, at?: Point): boolean;
  /** A key press the shell has not used; `true` when handled. */
  keydown?(app: App, event: KeyboardEvent): boolean;
  /** The design or the selection changed. */
  changed?(app: App): void;
  /** Replaces what layer types paint. */
  renderers?: Partial<NodeRenderers>;
}

const registered: Feature[] = [];

export const registerFeature = (feature: Feature): void => {
  registered.push(feature);
};
export const features = (): readonly Feature[] => registered;

export const featureRenderers = (): Partial<NodeRenderers> =>
  Object.assign({}, ...registered.map((feature) => feature.renderers ?? {}));
