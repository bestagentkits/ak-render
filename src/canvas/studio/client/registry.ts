/**
 * Where features plug into the Studio. Each feature is one object; the shell
 * asks every registered one, so a feature never edits the shell.
 */
import type { NodeRenderers } from '../../render/nodes.js';
import type { Point } from '../model/view.js';
import type { App } from './app.js';
import { addMessages } from './i18n.js';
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

/** What a mode started on the canvas says there, with the buttons that act on it. */
export interface ModeBar {
  hint: string;
  actions: HTMLElement[];
}

export interface Feature {
  id: string;
  /** Called once, when the canvas exists. */
  mount?(app: App, stage: Stage): void;
  /** A section of the properties panel, or `null` when it has nothing to say. */
  inspector?(app: App): HTMLElement | null;
  /** Shown over the canvas while the feature holds a mode open. */
  bar?(app: App): ModeBar | undefined;
  /** Entries of the Add menu. */
  adds?: ReadonlyArray<{
    id: string;
    /** The message that names it. */
    label: string;
    icon: string;
    run(app: App): void;
  }>;
  /** Drawn over the canvas, in screen coordinates. */
  overlay?(app: App, layer: SVGGElement): void;
  press?(app: App, press: Press): Gesture | undefined;
  /** Enter or a double click on a layer; `true` when the feature handled it. */
  open?(app: App, key: string, at?: Point): boolean;
  /**
   * A key press on the canvas or a button, before the shell acts on it; `true`
   * when handled. Fields, dialogs and the save key never reach it.
   */
  keydown?(app: App, event: KeyboardEvent): boolean;
  /** Buttons beside the drawing tools. A tool sets `app.tool` to its id and acts in `press`. */
  tools?: ReadonlyArray<{
    id: string;
    /** The message that names it. */
    label: string;
    /** An icon name, or path data on a 24 grid. */
    icon: string;
    /** A key such as `P` or `Ctrl+Shift+P`, which the shell binds to `run`. */
    shortcut?: string;
    pressed?(app: App): boolean;
    /** Left out of the toolbar; its key still works. */
    hidden?(app: App): boolean;
    disabled?(app: App): boolean;
    run(app: App, stage: Stage): void;
  }>;
  /** A block of its own under the layers or the properties, or `null` for now. */
  panel?(app: App): { side: 'left' | 'right'; title: string; body: HTMLElement } | null;
  /** Its strings, English then Vietnamese. Prefix the keys with the feature's id. */
  messages?: Record<string, readonly [string, string]>;
  /** Its styles. */
  css?: string;
  /** The message added to the key and pointer help. */
  help?: string;
  /** Replaces what layer types paint. */
  renderers?: Partial<NodeRenderers>;
}

const registered: Feature[] = [];

export const registerFeature = (feature: Feature): void => {
  if (feature.messages) addMessages(feature.messages);
  if (feature.css) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(feature.css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  registered.push(feature);
};
export const features = (): readonly Feature[] => registered;

export const featureRenderers = (): Partial<NodeRenderers> =>
  Object.assign({}, ...registered.map((feature) => feature.renderers ?? {}));
