// Run these unit files in full. Pin the assertions which cover the release contract.
export const unit = [
  [
    'P1 #248',
    'design-model',
    'reopens equal and serializes to the same bytes, whatever order it was built in',
    'upgrades older versions through migrations and refuses newer ones',
  ],
  [
    'P1 #253',
    'design-commands',
    'rejects an invalid batch without touching the document',
    'cannot be bypassed by unlocking in the same batch, or by a caller without that right',
  ],
  ['P1 #251', 'canvas-studio-model', 'refuses the whole batch when one layer is geometry locked'],
  ['P1 #252', 'canvas-layout-golden', 'translated-text.json', 'nested-rows-columns.json'],
  [
    'P1 #254',
    'canvas-text-fonts',
    'parses every bundled WOFF2 and agrees with the generated metrics',
  ],
  ['P1 #256', 'canvas-vector-path', 'reads every command and writes what it reads'],
  [
    'P1 #255',
    'canvas-io-package',
    'reads back the design it wrote, assets as files, byte for byte',
  ],
  [
    'P1 #255',
    'canvas-export-report',
    'names every layer of the frame once, inside instances too',
    'finds what is missing, doubled, unknown or unexplained',
  ],
  ['P2 #257', 'canvas-library-export', 'carries the fonts and pictures that came from the library'],
  [
    'P2 #259',
    'canvas-agent-edit',
    'refuses to change locks',
    'refuses an unrelated layer, also when another op is allowed',
  ],
  [
    'P2 #259',
    'canvas-agent-interfaces',
    'offers no way to make a grant',
    'gives the same answers, from grant to apply',
    'keeps a locked mixed batch atomic through both CLI and MCP',
    'rejects a confirmed proposal after the designer adds a lock',
  ],
  ['P2 #262', 'canvas-bridge-refresh', 'changes only the page it is asked to'],
  [
    'P2 #262',
    'canvas-bridge-deck',
    'carries no hidden layer or private name into the audience deck',
  ],
  [
    'P3 #260',
    'canvas-sdk',
    'bundles for the browser without the Studio, agent, or document runtime',
  ],
  [
    'P3 #261',
    'canvas-offline',
    'requires an explicit format, keeps publication clean and never overwrites on refusal',
  ],
  [
    'P3 #263',
    'canvas-studio-profile',
    'keeps clipping, depth, transformed shapes and locks identical to the exhaustive picker',
  ],
  ['P3 #264', 'editable-output', 'leaves an ordinary page without any editor byte'],
  ['P3 #264', 'canvas-matrix', 'blocks missing evidence and stops on failure'],
];

// Exact browser cases. The @gl suffix selects the separate Chromium project.
export const browser = [
  [
    'P1 #251',
    'canvas-studio-editing',
    'a button used from the keyboard keeps focus',
    'the keyboard hides and locks the selection, and the panel says so',
  ],
  [
    'P1 #253',
    'canvas-studio-files',
    'a file written elsewhere is never overwritten; save as keeps both',
    'a restored older draft stays in conflict over further reloads',
  ],
  ['P1 #254', 'canvas-studio-features', 'an input method composition is drawn and stored once'],
  [
    'P1 #254',
    'canvas-text',
    'follows CDP composition of Telex and VNI sequences',
    'advances match the font tables',
  ],
  [
    'P1 #255',
    'canvas-export-frame',
    'the HTML shows the frame without scripts or requests',
    'the command writes each format beside its report',
  ],
  ['P2 #262', 'canvas-bridge', 'reopens a linked frame in the Studio and refreshes one page only'],
  [
    'P3 #260',
    'canvas-sdk',
    'identical files have separate revisions, sessions and atomic undo batches',
    'read-only, unsupported protocol, rejected commands and locks have no side effects',
    'native undo and redo stay inside each draft and preserve the host history both ways',
    'a direct SDK export cannot detach a nested frame from a hidden ancestor',
    'repeated mounts release listeners, images and history, even when disposed during load',
  ],
  [
    'P3 #261',
    'canvas-offline',
    'file:// edits with download fallback reopen offline and publish only the visible frame',
    'Save a copy writes a new local file and reopens with an independent history',
    'cancellation, denied permission and aborted writes keep the draft and the original',
    'no-script preview is readable and the editor fits small and large screens',
    'without a required picture decoder the preview and complete source remain available',
    'print uses the last applied state across draft, cancel, undo and redo',
  ],
  [
    'P3 #263',
    'canvas-studio-recovery',
    'a lost WebGL device leaves an unsaved locked edit and history intact @gl',
    'supports editing from startup without WebGL',
    'panning culls only clipped roots and restores them in place',
    'an empty offscreen artboard reappears after an edit or load removes clipping',
  ],
];
