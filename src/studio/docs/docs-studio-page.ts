/**
 * The Docs Studio shell: one page and one stylesheet served from the studio's
 * loopback origin under a strict CSP (no inline script or style). Documents
 * themselves are the compiler's editable page, framed by this shell. Local
 * tooling only; nothing here ships in a compiled page.
 */

export const DOCS_STUDIO_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AK Docs Studio</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="app.css">
<script src="app.js" defer></script>
</head>
<body>
<a class="skip" href="#stage" data-t="skip">Skip to the document</a>
<nav class="sidebar" id="sidebar" aria-label="Documents" data-t-label="documents">
  <header class="brand">
    <span class="mark" aria-hidden="true"></span>
    <div><h1>Docs Studio</h1><p id="root" class="eyebrow"></p></div>
  </header>
  <button type="button" id="new" class="btn primary" data-t="newDocument">New document</button>
  <button type="button" id="import" class="btn" data-t="importPage">Import a page</button>
  <input type="file" id="import-file" accept=".html,.htm,text/html" hidden>
  <label class="search"><span class="sr" data-t="searchLabel">Search documents</span>
    <input type="search" id="q" placeholder="Search  ( / )" data-t-ph="searchHint" autocomplete="off"></label>
  <ul id="docs" class="docs"></ul>
  <p id="no-docs" class="hint" hidden></p>
  <button type="button" id="discard-drafts" class="btn quiet" data-t="discardDrafts" hidden>Discard Cloud drafts at this address</button>
  <button type="button" id="language" class="btn quiet" data-t="language" data-t-title="languageLabel">Tiếng Việt</button>
</nav>
<main class="stage" id="stage" tabindex="-1">
  <header class="toolbar">
    <button type="button" id="list-toggle" class="btn" aria-expanded="false" aria-controls="sidebar" data-t="showDocuments">Documents</button>
    <div class="heading">
      <h2 id="title" data-t="noDocumentOpen">No document open</h2>
      <p id="path" class="eyebrow"></p>
    </div>
    <div class="actions" role="toolbar" aria-label="Document" data-t-label="documentActions">
      <button type="button" id="write" class="btn primary" data-t="write" data-t-title="writeHint" hidden>Write</button>
      <button type="button" id="review-toggle" class="btn" aria-controls="history" aria-expanded="false" hidden data-t="review">Review</button>
      <button type="button" id="history-toggle" class="btn" aria-expanded="false" aria-controls="history" disabled data-t="history">History</button>
      <button type="button" id="export" class="btn" disabled data-t="exportDoc">Export</button>
      <button type="button" id="duplicate" class="btn" disabled data-t="duplicate">Duplicate</button>
      <button type="button" id="rename" class="btn" disabled data-t="rename">Rename</button>
      <button type="button" id="theme" class="btn" data-t="theme">Theme</button>
    </div>
  </header>
  <div id="banner" class="banner" role="alert" hidden><span id="banner-text"></span><button type="button" id="open-likely" class="btn primary" hidden></button><button type="button" id="reload" class="btn" data-t="reload">Reload from disk</button><button type="button" id="replace" class="btn" data-t="replace" hidden>Replace file</button><button type="button" id="recover" class="btn" data-t="recover" hidden>Recover history</button><button type="button" id="keep-text" class="btn primary" data-t="keepText" hidden>Download my text</button><button type="button" id="retry" class="btn primary" data-t="retry" hidden>Retry</button><details id="banner-more" class="technical" hidden><summary data-t="technical">Technical detail</summary><pre id="banner-detail"></pre></details></div>
  <div id="said" class="banner" role="alert" hidden><span id="said-text"></span><button type="button" id="said-close" class="btn" data-t="close">Close</button><details id="said-more" class="technical" hidden><summary data-t="technical">Technical detail</summary><pre id="said-detail"></pre></details></div>
  <section id="conflict" class="conflict" role="status" aria-labelledby="conflict-title" hidden>
    <h2 id="conflict-title"></h2>
    <p data-t="conflictText">Nothing was written.</p>
    <details id="conflict-details">
      <summary data-t="conflictDetails">What changed</summary>
      <div class="sides">
        <div><h3 data-t="conflictTheirs">They changed</h3><div id="conflict-theirs"></div></div>
        <div><h3 data-t="conflictMine">You changed</h3><div id="conflict-mine"></div></div>
      </div>
    </details>
    <div class="row"><button type="button" id="conflict-hide" class="btn" data-t="conflictHide">Hide</button><button type="button" id="conflict-show" class="btn" data-t="conflictShow">Show theirs</button></div>
  </section>
  <div class="opening-slot" role="status" aria-live="polite"><div id="opening" class="opening" hidden><span id="opening-text"></span><button type="button" id="stay" class="btn"></button></div></div>
  <div id="frame-host" class="frame-host">
    <div id="welcome" class="welcome">
      <p class="eyebrow kicker" data-t="welcomeEyebrow">Local and offline</p>
      <h2 data-t="welcomeTitle">Pick a document, or start one.</h2>
      <p data-t="welcomeText">Files stay in this folder as plain YAML or JSON. Every save is kept in history.</p>
      <div class="welcome-actions">
        <button type="button" id="welcome-new" class="btn primary" data-t="newDocument">New document</button>
        <button type="button" id="welcome-import" class="btn" data-t="importPage">Import a page</button>
      </div>
    </div>
    <div id="problem" class="welcome" role="alert" hidden>
      <h2 id="problem-title" tabindex="-1"></h2>
      <p id="problem-text"></p>
      <p id="problem-next"></p>
      <button type="button" id="problem-reload" class="btn primary" data-t="reload">Reload from disk</button>
      <details id="problem-more" class="technical"><summary data-t="technical">Technical detail</summary><pre id="problem-detail"></pre></details>
    </div>
  </div>
</main>
<aside id="history" class="history" aria-labelledby="history-title" hidden>
  <header><h2 id="history-title" data-t="history">History</h2><button type="button" id="history-close" class="btn" data-t="close">Close</button></header>
  <section id="review-panel" hidden>
    <h3 id="review-slide"></h3>
    <form id="review-form">
      <label for="review-text" data-t="reviewComment">Comment on this slide</label>
      <textarea rows="3" maxlength="1000" id="review-text" required></textarea>
      <button type="submit" class="btn primary" data-t="reviewPost">Post comment</button>
    </form>
    <button type="button" class="btn" id="review-refresh" data-t="reviewRefresh">Refresh comments</button>
    <ul id="review-list" aria-live="polite"></ul>
  </section>
  <ol id="revisions"></ol>
</aside>
<p id="toast" class="toast" role="status" aria-live="polite" hidden></p>

<dialog id="name-dialog" aria-labelledby="name-title">
  <form method="dialog" id="name-form">
    <h2 id="name-title">New document</h2>
    <fieldset id="kind-field"><legend data-t="kind">Kind</legend>
      <label class="choice"><input type="radio" name="kind" value="page" checked><span data-t="kindPage">Page</span></label>
      <label class="choice"><input type="radio" name="kind" value="deck"><span data-t="kindDeck">Slide deck</span></label>
    </fieldset>
    <label id="title-field"><span data-t="titleField">Title</span><input name="title" autocomplete="off" maxlength="200"></label>
    <label id="path-field"><span data-t="fileField">File name</span><input name="path" autocomplete="off" required maxlength="400" placeholder="report.yaml"></label>
    <p class="error" id="name-error" role="alert"></p>
    <details id="name-more" class="technical" hidden><summary data-t="technical">Technical detail</summary><pre id="name-detail"></pre></details>
    <div class="row"><button type="button" class="btn" data-close data-t="cancel">Cancel</button><button type="submit" class="btn primary" id="name-submit">Create</button></div>
  </form>
</dialog>

<dialog id="export-dialog" aria-labelledby="export-title">
  <form method="dialog" id="export-form">
    <h2 id="export-title" data-t="exportDoc">Export</h2>
    <fieldset><legend data-t="what">What</legend>
      <label class="choice"><input type="radio" name="kind" value="published" checked><span><b data-t="publishedCopy">Published copy</b><small data-t="publishedHelp">A clean page to send: no editor, no history.</small></span></label>
      <label class="choice"><input type="radio" name="kind" value="editable"><span><b data-t="editableCopy">Editable copy</b><small data-t="editableHelp">Carries the editor, so it can be changed offline.</small></span></label>
      <label class="choice" data-deck hidden><input type="radio" name="kind" value="presenter"><span><b data-t="presenterCopy">Presenter copy</b><small data-t="presenterHelp">Speaker view and timing. It holds your notes: keep it to yourself.</small></span></label>
      <label class="choice" data-deck hidden><input type="radio" name="kind" value="pptx"><span><b data-t="pptxCopy">PowerPoint</b><small data-t="pptxHelp">Editable slides for PowerPoint. Not verified in PowerPoint or Keynote.</small></span></label>
      <label class="choice" data-deck hidden><input type="radio" name="kind" value="pdf"><span><b data-t="pdfCopy">PDF</b><small data-t="pdfHelp">One page per slide. Uses a browser installed on this computer.</small></span></label>
      <label class="choice" data-deck hidden><input type="radio" name="kind" value="png"><span><b data-t="pngCopy">Images</b><small data-t="pngHelp">One PNG per slide, in a ZIP file. Uses a browser installed on this computer.</small></span></label>
    </fieldset>
    <fieldset id="history-choice" disabled><legend data-t="historyInCopy">History in the editable copy</legend>
      <label class="choice"><input type="radio" name="history" value="none" checked><span data-t="historyNone">None</span></label>
      <label class="choice"><input type="radio" name="history" value="all"><span data-t="historyAll">All versions</span></label>
      <label class="choice"><input type="radio" name="history" value="some"><span data-t="historySome">Only the versions I tick</span></label>
      <ul id="export-revisions" class="ticks" hidden></ul>
      <p class="hint" data-t="historyWarning">History holds earlier text. Share it only with people who may read it.</p>
    </fieldset>
    <fieldset id="export-from" hidden><legend data-t="exportFrom">Saved version to export</legend>
      <p id="export-refused" class="error" role="alert"></p>
      <ul id="export-saved" class="ticks saved"></ul>
    </fieldset>
    <div class="row"><button type="button" class="btn" data-close data-t="cancel">Cancel</button><button type="submit" class="btn primary" data-t="download">Download</button></div>
  </form>
</dialog>

<dialog id="confirm-dialog" aria-labelledby="confirm-title">
  <form method="dialog">
    <h2 id="confirm-title"></h2>
    <p id="confirm-text"></p>
    <div class="row"><button type="submit" class="btn" value="no" autofocus data-t="cancel">Cancel</button><button type="button" class="btn" id="confirm-copy" data-t="downloadCopy" hidden>Download a copy</button><button type="submit" class="btn primary" value="yes" id="confirm-yes"></button></div>
  </form>
</dialog>

<dialog id="preview-dialog" class="wide" aria-labelledby="preview-title">
  <header><h2 id="preview-title" data-t="version">Version</h2><form method="dialog"><button type="submit" class="btn" data-t="close">Close</button></form></header>
  <div id="preview-problem" class="welcome" role="alert" hidden></div>
  <iframe id="preview" title="Version preview" data-t-title="previewFrame"></iframe>
</dialog>
</body>
</html>
`;

export const DOCS_STUDIO_CSS = `:root {
  color-scheme: light dark;
  --bg: light-dark(#f6f5f2, #101114);
  --panel: light-dark(#ffffff, #17181d);
  --ink: light-dark(#17181c, #eceef2);
  --muted: light-dark(#5d616b, #9aa0ac);
  --line: light-dark(#e3e1da, #2a2c34);
  --accent: light-dark(#3b4fd8, #9aa8ff);
  --accent-ink: light-dark(#ffffff, #101114);
  --soft: light-dark(#eef0fd, #232741);
  --warn: light-dark(#fdf1d8, #3a2f14);
  --warn-ink: light-dark(#6b4600, #f3cf7a);
  --danger: light-dark(#b3261e, #ff9d96);
  --shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 8px 24px rgb(0 0 0 / 0.08);
  font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; height: 100dvh; display: grid; grid-template-columns: 280px minmax(0, 1fr); background: var(--bg); color: var(--ink); }
body.with-history { grid-template-columns: 280px minmax(0, 1fr) 320px; }
h1, h2 { margin: 0; font: 600 17px/1.25 ui-serif, Georgia, "Times New Roman", serif; letter-spacing: -0.01em; }
.kicker::before { content: ""; display: inline-block; width: 22px; height: 2px; margin-right: 8px; vertical-align: middle; background: var(--accent); }
.btn.quiet { border-color: transparent; background: none; color: var(--muted); }
#list-toggle { display: none; }
.eyebrow { margin: 0; color: var(--muted); font: 11px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.06em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.skip { position: absolute; left: -999px; }
.skip:focus { left: 8px; top: 8px; z-index: 30; background: var(--panel); padding: 8px 12px; border-radius: 8px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.sidebar { display: flex; flex-direction: column; gap: 12px; min-height: 0; padding: 16px; border-right: 1px solid var(--line); }
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.brand > div { min-width: 0; }
.mark { width: 26px; height: 26px; flex: none; border-radius: 8px; background: linear-gradient(140deg, var(--accent), color-mix(in srgb, var(--accent) 40%, var(--panel))); box-shadow: var(--shadow); }
.btn { appearance: none; min-height: 34px; padding: 6px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: inherit; font: inherit; cursor: pointer; }
.btn:hover:not(:disabled) { border-color: var(--accent); }
.btn:disabled { opacity: 0.45; cursor: default; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
input[type="search"], input:not([type]) { width: 100%; min-height: 34px; padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: inherit; font: inherit; }
.docs { list-style: none; margin: 0; padding: 2px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.doc { width: 100%; text-align: left; display: grid; gap: 1px; padding: 9px 10px; border: 1px solid transparent; border-radius: 10px; background: none; color: inherit; font: inherit; cursor: pointer; }
.doc:hover { background: color-mix(in srgb, var(--panel) 70%, transparent); border-color: var(--line); }
.doc[aria-busy="true"] { border-color: var(--accent); border-style: dashed; }
.doc[aria-current="true"] { background: var(--soft); border-color: color-mix(in srgb, var(--accent) 45%, transparent); }
.doc b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pill { justify-self: start; margin-top: 2px; padding: 0 7px; border-radius: 99px; background: var(--warn); color: var(--warn-ink); font-size: 11px; }
/* A file Studio has no history for yet is as it should be: a note, not a warning. */
.pill[data-status="untracked"] { background: color-mix(in srgb, var(--ink) 7%, transparent); color: var(--muted); }
.hint { margin: 4px 0; color: var(--muted); font-size: 12px; }
.stage { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--panel); }
.heading { min-width: 0; flex: 1 1 180px; }
.heading h2 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
.banner { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 16px; background: var(--warn); color: var(--warn-ink); }
body.cloud :is(#new, #import, .welcome-actions, #rename, #duplicate) { display: none; }
.opening-slot { position: relative; height: 0; z-index: 4; }
.opening.passing { pointer-events: none; }
.opening { position: absolute; top: 0; left: 0; right: 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 16px; background: var(--soft); border-bottom: 1px solid var(--line); }
.opening span { min-width: 0; overflow-wrap: anywhere; }
.conflict { display: grid; gap: 6px; max-height: 45dvh; overflow-y: auto; flex: none; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--panel); }
.conflict h2 { font-size: 15px; }
.conflict h3 { margin: 6px 0 0; font-size: 12px; }
.conflict p { margin: 0; color: var(--muted); }
.conflict summary { cursor: pointer; font-size: 12px; }
.sides { display: grid; grid-template-columns: 1fr 1fr; gap: 0 16px; }
.frame-host { position: relative; flex: 1; min-height: 0; display: flex; overflow: auto; }
.frame-host iframe { flex: 1; width: 100%; border: 0; background: var(--panel); }
.frame-host iframe.loading { position: absolute; inset: 0; height: 100%; visibility: hidden; }
.welcome { margin: auto; max-width: 34ch; padding: 24px; text-align: center; }
.welcome { border-top: 1px solid var(--line); }
.welcome h2 { font-size: 32px; line-height: 1.12; margin: 10px 0; text-wrap: balance; }
.welcome p { color: var(--muted); }
.welcome-actions { display: grid; gap: 8px; width: min(100%, 220px); margin: 20px auto 0; }
.welcome-actions .btn { min-height: 44px; }
#problem { max-width: 46ch; overflow-wrap: anywhere; }
#problem h2 { font-size: 24px; }
#problem-next { white-space: pre-wrap; }
.technical summary { cursor: pointer; font-size: 12px; opacity: 0.8; }
.technical pre { margin: 4px 0 0; max-height: 30dvh; overflow: auto; text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
.banner .technical { flex-basis: 100%; }
.banner + .banner:not([hidden]) { border-top: 1px solid var(--line); }
#problem .technical { margin-top: 16px; }
.history { display: flex; flex-direction: column; min-height: 0; border-left: 1px solid var(--line); background: var(--panel); }
.history > header, #preview-dialog > header { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-bottom: 1px solid var(--line); }
#review-panel { padding: 14px; overflow-y: auto; overflow-wrap: anywhere; }
#review-panel h3 { margin: 0 0 12px; }
#review-form { display: grid; gap: 6px; margin-bottom: 8px; }
#review-text { min-width: 0; width: 100%; resize: vertical; padding: 8px; font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; }
#review-list { padding: 0; list-style: none; }
#review-list li { padding: 10px 0; border-top: 1px solid var(--line); white-space: pre-wrap; }
#review-list .eyebrow { display: block; white-space: normal; }
.history ol { list-style: none; margin: 0; padding: 8px 14px 24px; overflow-y: auto; }
.rev { position: relative; padding: 10px 0 12px 18px; border-left: 2px solid var(--line); }
.rev::before { content: ""; position: absolute; left: -5px; top: 15px; width: 8px; height: 8px; border-radius: 50%; background: var(--muted); }
.rev.head::before { background: var(--accent); box-shadow: 0 0 0 4px var(--soft); }
.rev b { display: block; }
.rev .eyebrow { white-space: normal; }
.rev .actions { margin-top: 6px; }
.rev .btn { min-height: 28px; padding: 2px 9px; font-size: 12px; }
.changes { margin: 8px 0 0; padding: 0; list-style: none; font-size: 12px; }
.changes li { padding: 3px 0; border-top: 1px solid var(--line); }
.toast { position: fixed; left: 50%; bottom: 76px; translate: -50% 0; z-index: 20; display: flex; gap: 12px; align-items: center; margin: 0; max-width: min(90vw, 520px); padding: 10px 14px; border-radius: 10px; background: var(--ink); color: var(--bg); box-shadow: var(--shadow); }
dialog { width: min(440px, 92vw); padding: 20px; border: 1px solid var(--line); border-radius: 14px; background: var(--panel); color: var(--ink); box-shadow: var(--shadow); }
dialog::backdrop { background: rgb(8 9 12 / 0.45); }
dialog form { display: grid; gap: 12px; margin: 0; }
dialog label { display: grid; gap: 4px; }
fieldset { border: 1px solid var(--line); border-radius: 10px; margin: 0; padding: 8px 12px; }
fieldset:disabled { opacity: 0.5; }
dialog label.choice { display: flex; gap: 8px; align-items: flex-start; padding: 4px 0; }
.choice small { display: block; color: var(--muted); }
.ticks { list-style: none; margin: 4px 0; padding: 0 0 0 22px; max-height: 160px; overflow-y: auto; }
.ticks.saved { padding: 0; }
#export-refused { margin: 0 0 4px; overflow-wrap: anywhere; }
#export-dialog { overflow-y: auto; }
#kind-field label { display: flex; }
.row { display: flex; justify-content: flex-end; gap: 8px; }
.error { margin: 0; color: var(--danger); min-height: 1em; }
dialog.wide { width: min(1100px, 95vw); height: 90vh; padding: 0; }
dialog.wide[open] { display: flex; flex-direction: column; }
dialog.wide iframe { flex: 1; border: 0; width: 100%; }
@media (max-width: 800px) {
  body, body.with-history { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 36dvh) minmax(0, 1fr); }
  .sidebar { display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: auto auto auto minmax(64px, 1fr); overflow-y: auto; border-right: 0; border-bottom: 1px solid var(--line); gap: 8px; padding: 10px 12px; }
  .brand, .search, .docs, #no-docs { grid-column: 1 / -1; }
  .history { position: fixed; inset: 0 0 0 auto; width: min(340px, 100vw); z-index: 10; box-shadow: var(--shadow); }
  .btn { min-height: 44px; }
  #list-toggle { display: inline-block; }
  /* Two rows: the list button with the title, then every action on one line. */
  .toolbar { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; padding: 8px 12px; }
  .actions { grid-column: 1 / -1; gap: 4px; }
  .actions .btn { flex: 1 1 auto; min-width: 44px; padding: 6px 3px; font-size: 13px; white-space: nowrap; }
  .actions #theme { flex: 0 0 44px; font-size: 0; }
  .actions #theme::after { content: "◐" / ""; font-size: 18px; }
  /* Without a document there is nothing to act on: one row is enough. */
  body:not(.doc-open) .actions .btn:disabled { display: none; }
  body:not(.doc-open) .toolbar { grid-template-columns: auto minmax(0, 1fr) auto; }
  body:not(.doc-open) .actions { grid-column: auto; }
  body:not(.doc-open), body.with-history:not(.doc-open) { grid-template-rows: minmax(0, 1fr) auto; }
  body:not(.doc-open) .frame-host { display: none; }
  body.doc-open { grid-template-rows: minmax(0, 1fr); }
  body.doc-open .sidebar { display: none; }
  .conflict { max-height: 34dvh; padding: 8px 12px; gap: 4px; }
  .sides { grid-template-columns: 1fr; }
  body.doc-open.list-open { grid-template-rows: minmax(0, 75dvh) minmax(0, 1fr); }
  body.doc-open.list-open .brand { display: none; }
  body.doc-open.list-open .sidebar { grid-template-rows: auto auto minmax(180px, 1fr); }
  body.doc-open.list-open .sidebar { display: grid; }
}
/* The narrowest phones: the theme mark sits beside the title, so the document's actions keep one row. */
@media (max-width: 360px) {
  body.doc-open .toolbar { position: relative; }
  body.doc-open .heading { padding-right: 52px; }
  body.doc-open .actions #theme { position: absolute; top: 8px; right: 12px; width: 44px; }
  .actions .btn { padding-inline: 2px; font-size: 12px; }
}
`;
