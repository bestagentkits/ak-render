# Canvas typography

How text layers of a [`.akdesign` file](design-files.md) are measured, wrapped and edited. The code
is in [`src/canvas/text/`](../src/canvas/text/index.ts). It is pure and deterministic: no browser,
system font, clock or locale decides a result.

## Why AK sets the lines itself

A browser breaks lines with whatever font and engine it has. `layoutText` breaks them once, from the
fonts' own tables, and returns positioned fragments. A renderer draws each fragment at its `x` and
the line's `baseline`, so an editor, a saved file and an export agree, and the text stays real text.

A renderer must:

- apply `TEXT_RENDERING_CSS` (no kerning, ligatures or synthetic faces, linear advances);
- declare the bundled faces with `canvasFontFaceCss`, whose ranges are what each file covers;
- draw `fragment.shaped`, escaped, and never clip inside `layout.ink`;
- treat `substitutions`, `missing` and `diagnostics` as something to show, not to swallow.

## Text is never rewritten

Stored text keeps its composed or decomposed form, controls and surrogates. `shaped` is a separate
drawing string: composed (NFC), without characters that have no glyph by nature, and U+FFFD for half
a surrogate pair. Composing matters for Vietnamese, because no bundled subset has the combining
circumflex, breve or horn. All offsets refer to the stored text, and caret movement and deletion go
by grapheme cluster.

## Fonts

A family is one of the bundled faces (`AK Geist` and the others) or the `family` of a font asset of
the design, matched exactly to the text style's `fontFamily`; an asset's `name` is only for display.
The asset's `weight` and `fontStyle` say which text it serves, and a variable file is held to that
weight range. Where the file's own tables say otherwise, the asset wins and `documentFonts` reports
`font-face-mismatch`. There is no system font lookup. A family that is not available is set in
`AK Geist` and listed in `substitutions`. Text that names no family is set in `AK Geist`
(`DEFAULT_FONT_FAMILY`, shared with the style lock). Local TTF, OTF, WOFF and WOFF2 files are bounded before
decompression, and `documentFonts` also has one budget of faces and decompressed bytes for a whole
design (`FONT_LIMITS`); fonts past it are listed in `problems` and the text falls back. Faces load in
the order of [`fontLoadOrder`](../src/design/commands/font-order.ts): what style-locked text is set
in, then what other text is set in, then the rest, by family and face, whatever their asset ids.

Nonspacing and enclosing marks take no advance. `layout.ink` follows the weight: for a variable face
it is an upper bound from the outlines and their variations, plus room for each uncomposed mark.
Measuring a local variable font has its own budget. A face over it, or with parts placed by point
numbers or in another way that cannot be bounded, is still used: its `head` box widened by a quarter
em each way is an estimate, marked `inkEstimated` and reported by `documentFonts` as
`font-ink-estimated`. A renderer may see paint outside an estimated bound.

### Spaces and the non-breaking hyphen

The spaces U+2000 to U+200A and U+202F have the widths a browser's shaper gives a face without them:
a share of the em, the width of a digit (figure space) or of a period (punctuation space), or half a
space (narrow no-break space). A fragment with `gap` draws nothing, so the width never depends on
which font file a browser would have picked. Bundled faces always use these widths; a local font
that has the glyph uses its own. U+2011 is drawn as the face's own hyphen.

A browser left to set such a line by itself can differ: `AK Bricolage Grotesque`, `AK Inter Tight`
and `AK Plus Jakarta Sans` have their own thin space in the Latin file but not in the Vietnamese one,
and next to Vietnamese letters a browser gives the figure and punctuation spaces the width of a
plain space.

Weight-dependent glyph swaps (`rvrn`, used by `AK Fraunces`) are applied, as a browser applies them.
Measured in headless Chromium 159 on Linux, line widths of the bundled faces differ from the browser's
by at most 0.17 px at 96 px and 0.03 px at 16 px
([result](artifacts/canvas-text-widths.json), [rendering](artifacts/canvas-text-render.png),
`tests/browser/canvas-text.spec.ts`; `RECORD_CANVAS_TEXT=1` rewrites both).

`OS/2.fsType` decides embedding. Restricted, bitmap-only and missing `OS/2` refuse it;
preview-and-print allows PDF and PNG but not editable files. When a file sets several permission
bits, the most restrictive one wins. Refusal is reported; measuring and editing still work.

## Editing

`EditState` and the functions around it are the whole editing model: insert, delete by grapheme or
word, style runs, clipboard and input-method composition. Edits with the same `gestureOf` are one
undo step; the key names the layer and the editing session, so pass your own `session` token when
gestures must be predictable. Give `setStyle` a `gesture` while a control is dragged. `wordBoundary`
and `wordRangeAt` use the same words as word delete. The on-canvas editor itself is part of the
[Studio](canvas-studio.md).

### What a host does

1. Open a layer with `editStateFor(session.document, layerId)`, which also reads the locks.
2. On each input event, `state = storeEdit(session, state, op(state))`. Reset a plain text field
   whose value differs from `state.text`, and show `state.refused`.
3. After any other change of the document (an outside edit, undo, redo or restore), call
   `rebaseEditState`, and close the editor when it returns nothing.
4. Do nothing on blur, save or autosave. Outside a composition every edit is already stored.
   `endBurst` is optional and only makes the next typing a new undo step.

`storeEdit` checks that the layer still holds what the state did, stores `editCommand` of the new
state under its gesture, and on failure returns the document's state with `refused` set. It returns
nothing when the layer is gone. `editCommand` returns nothing while composing. A composition that
the refused edit ended is dropped with it, so nothing on screen is left unstored. After a style
refusal, here or by the editor, the next typing takes the style of the text around it, not the one
that was refused.

A paste without plain text changes nothing, and so does `setSelection` with the selection already in
place. Fields of a run that this version does not know stay on their text through edits, and text
typed there takes them along with the style; a copy leaves them out.

### Undo steps of typed text

Three things are kept apart. What is on screen is stored at once. The style and link of what is being
typed stay in the state, so a word taken back to nothing is typed again with them. Which edits share
an undo step is decided from the edits themselves, and where that guess is wrong the price is one
more undo step, never lost text.

- Typing that goes on where it was is one step. A new line, a typed-over selection or another spot
  starts one, and so does a paste, a word or forward delete, a cut of more than one grapheme, a
  style, a link, a moved selection or `endBurst`.
- A run of single Backspaces is a step of its own from the first one.
- When typing resumes where such a run ended, within the last 8 Latin letters of what was typed
  before it, it was a rewrite: the run and the typing join the step the run followed. Input methods
  such as Telex, VNI and Unikey that send Backspaces therefore give one step, as do those that
  compose or replace a range. Chinese, Japanese, Thai, digits and punctuation are never in that
  window.

Accepted limits:

- Erasing up to 8 Latin letters of the word just typed and typing again at once is one step; the
  erased letters are not in undo.
- A rewrite longer than 8 letters, or one that goes back over a space, takes two or three steps.
  Style and link are kept, except under a style lock, below.
- A method that lets a tone digit into the text and takes it back by Backspace, instead of consuming
  the key or replacing the range, gives separate steps.
- Under a style lock, text whose styled span was emptied can take that style again only inside the
  same step. Typing it again after a longer run, over a space, or in writing outside the window (a
  bold `中文` selected, typed as `中`, erased and typed once more) is refused visibly; undo brings the
  styled text back.
- An outside change between the Backspaces and the retype splits the step, with the same refusal
  under a style lock.
- An outside edit of the same layer drops the input in flight visibly. A crash loses an open
  composition's preedit.

### Changes from outside

The state is a copy of the layer. `rebaseEditState` reads the layer again. While the layer holds what
the state does, the state goes on as it was. Otherwise it takes the new text, keeps the selection
where it still fits, and the next edit is a new step. A composition stays open: its preedit is set
into the fresh text where it was, in place of the range it was replacing unless that range changed
outside, in which case nothing is replaced. A cancelled composition leaves the text as it was, the
selection it was composed over included.

### Style locks

A style lock lets text be edited as long as nothing is restyled. The editor and the design session
ask the same function, [`keepsStyles`](../src/design/style-survival.ts), which states the rule. Text
typed in a locked layer takes the style it would normally inherit, and pasted text does too, keeping
its links. Restyling is refused with `style-locked`, also inside a text edit. Where one style runs
through the whole text, any edit of the text passes. In text of mixed styles, an edit too large to
compare is refused too: replacing a few thousand characters with as many others at once. The rule
keeps as much text as it can, so typing a letter over a selection of mixed styles that contains the
same letter in another style can be refused.

Under a style lock, replacing text of mixed styles in one step (paste or composition) can be refused
even though typing the same words letter by letter is accepted, because one large replacement keeps
the letters the two texts share. Replace it in smaller parts, or ask the person editing to unlock.

A content lock refuses text and link changes with `content-locked`.

The clipboard reads plain text and AK's own typed-run format, never HTML. A typed payload is checked
as a design would be, so an unsafe link target leaves only the plain text.

### Links

A run may carry `href`. Text typed or pasted strictly inside a link is linked, at either edge it is
not. Replacing a selection that lies wholly inside one link keeps the link, and typing that goes on
from the replacement stays in it; a selection that crosses an edge gives unlinked text. A content
lock covers link targets, a style lock the rest of a run.

`setLink` sets or changes the link of the selection, or of the whole link at the caret, and removes
it with `null`. A new link leaves out spaces at its ends and is one undo step. It is refused with
`unsafe-link`, `content-locked` or `nothing-to-link`.

Each layout fragment that lies in a link has its `href`, and no fragment covers two links, so a
renderer can draw real links. A target `isSafeHref` refuses is left out and reported as
`unsafe-link`.

## Limits

- A line with right-to-left letters is ordered by the Unicode bidirectional algorithm, the
  paragraph taking the direction of its first strong letter; `align` is unchanged. Direction
  controls are reported and not applied. Arrow keys still move through the text in its stored
  order.
- Arabic, Syriac, N'Ko and Adlam letters are measured one by one, not in their joined forms.
  Where a font of the design has them, the run is stretched or squeezed to the measured width, so
  letter shapes can look wider than the font draws them; `joined-width-estimated` reports it.
- Bracket pairs are looked for up to 63 open brackets in a paragraph, as the algorithm limits it.
- No kerning, ligatures or hyphenation dictionary. A soft hyphen breaks a word.
- A character no face has, emoji included, gets an estimated width and a `missing-glyph` report.
- Line breaking covers spaces, hyphens, soft and zero-width break points and CJK. With no space,
  narrow characters break as Chromium breaks them: printable ASCII, letters of other alphabets,
  dashes, ellipses, currency signs and curly quotes, compared on every two and three of them and on
  currency signs before bracketed numbers. Fullwidth currency signs such as `＄` can break
  differently. Other symbols outside ASCII were not compared. After splitting a word between
  characters, the browser reads what follows from the start of the new line; the engine does that
  only for a hyphen before a digit, so a split sum such as `(€5)€10` can wrap differently. Beside
  wide text the UAX #14 classes bind punctuation, quotes and small kana, as CSS `line-break: strict`
  does (by default Chromium breaks before small kana); this is not the whole of
  UAX #14 (Thai, Lao and Khmer break only at spaces).
- Grapheme segmentation leaves out the Indic conjunct rule.

## Not verified here

Chromium composition events driven through the DevTools protocol are not a real input method. A
person has to check, on macOS, Windows (also with Unikey or EVKey), iOS and Android: type
`Tiếng Việt: nghiêng, đẵng, ợ ỹ ặ` in Telex and VNI, fast, mid-word and over a selection; nothing
doubled or dropped, style and links kept, one undo per word, identical after reopen. Safari and Firefox measurement and
the system clipboard shared with other applications are also unchecked.
