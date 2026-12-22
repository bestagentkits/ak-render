# Slides: the web deck

`ak-render render deck.yaml --out deck.html` compiles a deck (`kind: deck`, see
[deck.md](./deck.md)) to one self-contained HTML file. It plays offline, makes no
network request and carries only the audience copy: no speaker notes, timing
targets, hidden slides or hidden objects. `ak-render validate deck.yaml` reports
the same diagnostics without writing a file.

## Player API

The compiled file exposes `window.akDeck` once its script has run. Presenter,
editor and export tools drive the deck through it instead of through the markup.

```ts
type State = { slideId: string; index: number; step: number; steps: number; count: number };

window.akDeck: {
  state(): State;
  /** Omit slideId for the current slide. step defaults to 0; 'final' shows every reveal. */
  goTo(slideId?: string, step?: number | 'final'): boolean; // false: unknown id
  next(): boolean;      // next reveal step, then next slide; false at the end
  previous(): boolean;  // the reverse; false at the start
  on(name: 'change', listener: (state: State) => void): () => void; // returns unsubscribe
  freeze(target?: { slideId?: string; step?: number | 'final' }): State | null;
  ready: Promise<State>; // fonts and pictures are decoded
}
```

- `change` fires when the slide or step changes, whatever caused it. It does not
  fire for the state the deck opened on; read `state()` for that.
- `index` and `count` cover the slides in the file, so hidden slides are never
  counted or visited.
- `freeze` is for capture: it shows one slide without controls, animation or
  pointer, `step` defaults to `'final'`, and from then on keyboard, pointer,
  touch and link input are ignored and the saved position is left alone. Only the
  API moves the deck afterwards. Reload to leave it. `null` means unknown id.

Each slide is `section[data-ak-slide="<id>"]`. Its `data-ak-step` is the reveal
step it currently shows (every step for slides other than the current one, and in
the file before the script runs). The current slide has the class `is-current`.
