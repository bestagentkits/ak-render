import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { audienceDeck, resolveDeck, validateDeck } from '../../../src/deck/index.ts';
import { decodeBase64 } from '../../../src/spec/embedded-assets.ts';
import { writeHtml } from './html.ts';
import { writeGenPptx } from './pptx-gen.ts';
import { type ImageData, writeNativePptx } from './pptx-native.ts';

const source = readFileSync(new URL('../../../fixtures/decks/handoff.yaml', import.meta.url), 'utf8');
const variants: Record<string, string> = {
  handoff: source,
  // A font nothing installs or bundles: geometry must not change between runs.
  'missing-font': source.replace('theme: editorial', 'theme: { tokens: { font-heading: "Nonexistent Sans, sans-serif", font-body: "Nonexistent Sans, sans-serif" } }'),
};
const out = new URL('./', import.meta.url);
mkdirSync(out, { recursive: true });
const report: Record<string, unknown> = {};
for (const [name, text] of Object.entries(variants)) {
  const checked = validateDeck(text);
  if (!checked.deck) throw new Error(JSON.stringify(checked.diagnostics));
  const deck = checked.deck;
  // Each copy is written from its own assets, so a projection that loses one fails here.
  const imagesOf = (model: typeof deck) => new Map<string, ImageData>(
    Object.entries((model.assets ?? {}) as Record<string, { type: string; data: string }>).map(([id, a]) => [id, { bytes: decodeBase64(a.data), ext: a.type.split('/')[1] as string }]),
  );
  const images = imagesOf(deck);
  const run = process.argv[2] ?? '1';
  const resolved = resolveDeck(deck);
  writeFileSync(new URL(`${name}.geometry-${run}.json`, out), JSON.stringify(resolved.slides.map((s) => s.objects.map((o) => ({ id: o.id, frame: o.frame, fontSize: o.text?.fontSize, lines: o.text?.paragraphs.map((p) => p.lines), rows: o.table?.rowHeights }))), null, 1));
  const audience = audienceDeck(deck);
  writeFileSync(new URL(`${name}.html-${run}.html`, out), writeHtml(resolveDeck(audience), audience.meta, imagesOf(audience)));
  writeFileSync(new URL(`${name}.native-${run}.pptx`, out), writeNativePptx(resolved, deck.meta, images, { notes: true }));
  writeFileSync(new URL(`${name}.gen-${run}.pptx`, out), await writeGenPptx(resolved, deck.meta, images, { notes: true }));
  writeFileSync(new URL(`${name}.audience.pptx`, out), writeNativePptx(resolveDeck(audience), audience.meta, imagesOf(audience)));
  report[name] = { diagnostics: resolved.diagnostics.map((d) => `${d.details?.rule} ${d.path}`) };
}
console.log(JSON.stringify(report));
