// The deck features that have landed in this tree. While a feature is not listed
// here, its matrix rows are blocked and their tests skip. Once it is listed, a
// tree without it fails instead, so a moved or deleted module cannot turn the
// matrix into skips. Add 'player' or 'pptx' in the change that lands it.

export const FEATURES = {
  player: { module: 'src/deck/html/compile.ts', what: 'the HTML deck player' },
  pptx: { module: 'src/deck/pptx/index.ts', what: 'the PowerPoint export' },
};

export const LANDED = ['player', 'pptx'];
