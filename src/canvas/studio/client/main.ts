/** Boots the Studio: state, canvas, panels, keys, then the first file. */
import { App, type Workspace } from './app.js';
import { imageFeature } from './features/image.js';
import { importFeature } from './features/import.js';
import { layoutFeature } from './features/layout.js';
import { libraryFeature } from './features/library.js';
import { textFeature } from './features/text.js';
import { vectorFeature } from './features/vector.js';
import { Files } from './files.js';
import { attachPointer } from './gestures.js';
import { setLanguage, t } from './i18n.js';
import { attachKeyboard } from './keyboard.js';
import { features, registerFeature } from './registry.js';
import { Shell } from './shell.js';
import { Stage } from './stage.js';

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

async function boot(): Promise<void> {
  const language = remembered('ak-canvas-language') ?? navigator.language;
  setLanguage(language.startsWith('vi') ? 'vi' : 'en');
  document.title = t('appName');
  const app = new App();
  app.workspace = (remembered('ak-canvas-workspace') as Workspace | null) ?? 'design';
  if (app.workspace !== 'graphics') app.workspace = 'design';
  for (const feature of [
    layoutFeature,
    textFeature,
    vectorFeature,
    imageFeature,
    importFeature,
    libraryFeature,
  ])
    registerFeature(feature);
  const stage = new Stage(app);
  for (const feature of features()) feature.mount?.(app, stage);
  const files = new Files(app);
  const shell = new Shell(app, stage, files);
  document.getElementById('app')?.replaceChildren(shell.element);
  attachPointer(app, stage, attachKeyboard(app, stage, files));
  if (await files.begin()) stage.fitAll();
  files.started = true;
  app.emit('selection');
  document.body.dataset.ready = 'true';
}

void boot();
