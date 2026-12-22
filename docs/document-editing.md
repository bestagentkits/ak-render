# Editing a saved document with revisions

A document is a Page Spec file plus its revision history, kept in one folder. A person and an agent can both change it, and a write made on an old revision is refused instead of overwriting the other's work. The same rules serve `ak-render document` and the local MCP `document` tool; action names, arguments and `DOC_*` refusals follow the hosted tool described in [documents](documents.md). The storage format belongs to `src/document/file-store.ts`, the rules to `src/document/document-service.ts`.

## Where it runs

- CLI: `ak-render document <action> ... --root <dir>`. The root defaults to `AK_RENDER_DOCUMENTS_DIR`, then the current directory. Add `--actor agent` when an agent drives it.
- MCP: start `ak-render mcp` with `AK_RENDER_DOCUMENTS_DIR=<dir>`. Without it the `document` tool is not listed. Every path stays inside that folder, hidden names are refused, and nothing is uploaded or published.

## Example

An agent drafts `report.yaml`. It reads the outline (revision 1), a person then rewrites the conclusion (revision 2), and the agent's chart update, still based on revision 1, arrives late.

```sh
ak-render document outline report.yaml --root reports --actor agent
# doc-… revision 1: Quarterly report
#   intro (hero) Quarterly report
#   revenue-chart (chart) Revenue
#   conclusion (text) Draft conclusion.

ak-render document patch report.yaml '[{"op":"replace","path":"/blocks/@conclusion/text","value":"Approved by Lan."}]' --base 1 --root reports

ak-render document patch report.yaml '[{"op":"replace","path":"/blocks/@revenue-chart/title","value":"Revenue, FY26"}]' --base 1 --root reports --actor agent
# DOC_CONFLICT: baseRevision 1 is not the head 2; nothing was written.
# changed blocks: conclusion
# next: ak-render document read <id> --block revenue-chart,conclusion

ak-render document read report.yaml --block revenue-chart,conclusion --root reports
ak-render document patch report.yaml '[{"op":"replace","path":"/blocks/@revenue-chart/title","value":"Revenue, FY26"}]' --base 2 --root reports --actor agent
ak-render document diff report.yaml --from 2 --to 3 --root reports
```

Revision 3 differs from revision 2 only in the chart title. The person's conclusion and all three revisions remain. The tool call for the same edit is `{"action":"patch","documentId":"…","baseRevision":2,"ops":[…]}`.

## Rules

- `get` answers an outline (`key`, `type`, short `text`); `blocks` reads those blocks and the datasets they use; `includeSpec` reads everything. No answer holds HTML or binary data.
- A patch applies completely or not at all. A failed operation or an invalid result is `DOC_REJECTED` and writes no revision.
- `overlap` in a conflict lists blocks your edit targets that someone else also changed. Read them before writing again.
- `idempotencyKey` makes a retried write replay its first answer.
- `restore`, `undo`, overwriting an existing file and exporting an HTML reading copy need `confirm: true` (`--confirm`). Ask the person first; the flag records that answer, it does not verify it.
- `export` writes a file in the folder: `.yaml`/`.json` is the spec, `.html` is a clean page with no editor or history. Sending it anywhere is a separate, deliberate step.

## Cost

`pnpm build && node benchmarks/document-edit-cost.mjs` compares the targeted flow with rewriting the whole spec. Its token figures are estimates (bytes divided by four), not measurements from a model.
