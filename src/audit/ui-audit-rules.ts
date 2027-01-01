/**
 * The audit-ui rule registry: every rule id the visual audit can report, with
 * its preset, default severity and the deterministic fix it suggests.
 *
 * Findings only ever name a rule from this table, so a report, the docs and a
 * baseline agree on what a rule means. A rule's fix may name the block type it
 * applies to; it never invents spec values.
 */

export type UiSeverity = 'error' | 'warning' | 'info';

/** Severities from most to least serious; `none` gates nothing. */
export const UI_SEVERITIES: readonly UiSeverity[] = ['error', 'warning', 'info'];

export type UiAuditPreset = 'quick' | 'publication';

export const UI_AUDIT_PRESETS: readonly UiAuditPreset[] = ['quick', 'publication'];

/**
 * An opt-in rubric: extra rules that judge a page against a publication
 * standard. A rubric adds to either preset; its structural rules run with
 * `quick`, its measured rules only with `publication`.
 */
export type UiAuditRubric = 'editorial';

export const UI_AUDIT_RUBRICS: readonly UiAuditRubric[] = ['editorial'];

/**
 * Version of each rubric's rule set. It changes whenever a rubric rule is
 * added, removed, or its threshold or severity changes, so a stored report or
 * baseline names the rubric it was measured against.
 */
export const UI_AUDIT_RUBRIC_VERSIONS: Readonly<Record<UiAuditRubric, number>> = { editorial: 1 };

export interface UiRule {
  id: string;
  /** `quick` rules read the spec and the compiled markup; `publication` rules need a browser. */
  preset: UiAuditPreset | 'both';
  severity: UiSeverity;
  summary: string;
  fix: string;
  /** Set for rules that run only when this rubric is requested. */
  rubric?: UiAuditRubric;
  /**
   * Rubric rules only. `objective`: a measurable defect (a reader loses
   * content or cannot read it), which may be an error. `advisory`: a design
   * judgement, never above `warning`, so it cannot fail the default gate.
   */
  kind?: 'objective' | 'advisory';
}

/** The editorial rubric (version in `UI_AUDIT_RUBRIC_VERSIONS`). */
const editorial = (
  fields: Omit<UiRule, 'rubric'> & { kind: 'objective' | 'advisory' },
): UiRule => ({
  ...fields,
  rubric: 'editorial',
});

const EDITORIAL_RULES: readonly UiRule[] = [
  editorial({
    id: 'editorial/duplicate-h1',
    preset: 'quick',
    kind: 'objective',
    severity: 'error',
    summary:
      'The page has no h1 or more than one (error), or its h1 repeats a story headline word for word (warning).',
    fix: 'Give the page one title: a publication-header name or meta.title. Do not set meta.title to the lead headline; name the page or edition instead.',
  }),
  editorial({
    id: 'editorial/weak-h1',
    preset: 'publication',
    kind: 'advisory',
    severity: 'warning',
    summary: 'A story or section heading renders at least as large as the page h1.',
    fix: 'Open an editorial page with a publication-header, whose name outranks every headline; or move the large story below a page title that names the edition.',
  }),
  editorial({
    id: 'editorial/lead-prominence',
    preset: 'quick',
    kind: 'advisory',
    severity: 'warning',
    summary:
      'A page of stories has no lead story, more than one, or a lead that is not the first story a reader meets.',
    fix: 'Mark exactly one story prominence: lead and put it first (in editorial-layout, in the lead region); set the others to feature or brief.',
  }),
  editorial({
    id: 'editorial/secondary-density',
    preset: 'quick',
    kind: 'advisory',
    severity: 'warning',
    summary: 'The secondary column of an editorial-layout carries much more text than its lead.',
    fix: 'Move the longest secondary story into the lead region, or cut secondary stories to a summary and keep their body for a later section.',
  }),
  editorial({
    id: 'editorial/hidden-primary',
    preset: 'quick',
    kind: 'advisory',
    severity: 'warning',
    summary:
      'The lead story, or most story text, sits behind a closed accordion section, a later tab or a later carousel slide.',
    fix: 'Keep the lead and the main stories in the page flow; use accordion, tabs or carousel for supporting detail only.',
  }),
  editorial({
    id: 'editorial/long-headline',
    preset: 'quick',
    kind: 'advisory',
    severity: 'info',
    summary:
      'A headline is longer than its prominence carries well (lead 110, feature 90, brief 72 characters; the page h1 60).',
    fix: 'Shorten the headline to the claim and move the rest into the story summary.',
  }),
  editorial({
    id: 'editorial/uniform-weight',
    preset: 'quick',
    kind: 'advisory',
    severity: 'warning',
    summary:
      'Four or more stories in a row carry the same prominence and treatment, so nothing leads the eye.',
    fix: 'Vary prominence (one lead, a few features, the rest briefs) or give only the strongest of them a photo.',
  }),
  editorial({
    id: 'editorial/reference-visibility',
    preset: 'quick',
    kind: 'advisory',
    severity: 'info',
    summary:
      'A story names no source or byline and is attributed only by a link (info), or a references list sits behind a closed section or later tab (warning).',
    fix: 'Set the story source (and byline when known), and keep the references block in the page flow rather than inside accordion, tabs or carousel.',
  }),
  editorial({
    id: 'editorial/measure',
    preset: 'publication',
    kind: 'advisory',
    severity: 'warning',
    summary:
      'Body text runs more than 90 characters a line, or fewer than 25 on a tablet or desktop.',
    fix: 'Report this as a compiler issue with the block type and viewport: the compiler owns columns and the measure token; meanwhile a theme may lower its measure token.',
  }),
  editorial({
    id: 'editorial/tight-line-break',
    preset: 'publication',
    kind: 'advisory',
    severity: 'info',
    summary:
      'Wrapped text is set with lines closer than its type allows (headings under 0.9, text under 1.3 times the font size), or a headline wraps to a stranded short last line.',
    fix: 'For a stranded word, shorten or reword the headline; for tight leading, report this as a compiler issue with the block type and viewport.',
  }),
  editorial({
    id: 'editorial/hidden-citation',
    preset: 'publication',
    kind: 'objective',
    severity: 'error',
    summary:
      'A source, byline, credit or reference visible on screen is missing in print or without JavaScript.',
    fix: 'Report this as a compiler issue with the block type and mode; attribution must survive print and no-JS. Moving the reference out of a control-only block avoids it meanwhile.',
  }),
  editorial({
    id: 'editorial/print-legibility',
    preset: 'publication',
    kind: 'objective',
    severity: 'warning',
    summary:
      'In print, text is set below 7pt (warning) or falls below WCAG AA contrast on the paper (error).',
    fix: 'Report this as a compiler issue with the block type; meanwhile raise the theme font-size-base or darken the text-muted token of the light scheme.',
  }),
];

const RULE_LIST: readonly UiRule[] = [
  {
    id: 'ui/theme-contrast',
    preset: 'quick',
    severity: 'error',
    summary: 'A theme text colour falls below WCAG 2.2 AA (4.5:1) on a surface it is drawn on.',
    fix: 'Darken (light scheme) or lighten (dark scheme) the named foreground token, or move the surface token further from it, until the pair reaches 4.5:1.',
  },
  {
    id: 'ui/wide-table',
    preset: 'both',
    severity: 'warning',
    summary: 'A table is much wider than a phone screen and is read by scrolling sideways.',
    fix: 'Drop columns a reader does not need on this page, split the table into two, or move per-row detail into a key-value or card list.',
  },
  {
    id: 'ui/broken-anchor',
    preset: 'both',
    severity: 'warning',
    summary: 'A link into the page (`#name`) matches no element, so clicking it does nothing.',
    fix: 'Point the link at a section id or at a full URL. A section with `id: models` is reached by `#models`.',
  },
  {
    id: 'ui/long-chart-label',
    preset: 'quick',
    severity: 'info',
    summary: 'A chart category label is long enough to crowd or be cut at narrow widths.',
    fix: 'Shorten the category values the chart labels (12 characters or fewer reads at every width), and keep the full wording in the data table or the chart summary.',
  },
  {
    id: 'ui/horizontal-overflow',
    preset: 'publication',
    severity: 'error',
    summary:
      'The page scrolls sideways: an element is wider than the viewport, as rendered or with its disclosures open.',
    fix: 'Shorten the unbroken text (URL, identifier, number) in this block or move wide content into a block that scrolls on its own, such as a table or code block.',
  },
  {
    id: 'ui/clipped-chart-label',
    preset: 'publication',
    severity: 'warning',
    summary: 'A chart label is drawn outside the chart and is cut off.',
    fix: 'Shorten the category or series values this chart labels, or use fewer categories, so every label fits inside the chart at this width.',
  },
  {
    id: 'ui/text-contrast',
    preset: 'publication',
    severity: 'error',
    summary: 'Rendered text is below WCAG 2.2 AA contrast against the background it is drawn on.',
    fix: 'Adjust the theme tokens this block draws with (text, text-muted or a tone token against its surface) until the pair reaches 4.5:1, or 3:1 for large text.',
  },
  {
    id: 'ui/small-text',
    preset: 'publication',
    severity: 'warning',
    summary: 'Readable text is set below 10px at this viewport.',
    fix: 'Raise the theme font-size-base token, or a font-scale that shrinks this text, so every label stays at 10px or more on every viewport.',
  },
  {
    id: 'ui/touch-target',
    preset: 'publication',
    severity: 'warning',
    summary:
      'A control (or the label that activates it) is smaller than the WCAG 2.2 AA target size, 24px, in its shorter dimension on a phone.',
    fix: 'The compiler sizes controls; report this as a compiler issue with the block type and viewport, and avoid wrapping the control in a denser layout in the meantime.',
  },
  {
    id: 'ui/broken-image',
    preset: 'publication',
    severity: 'error',
    summary: 'An image failed to load.',
    fix: 'Point the image source at a file that exists beside the page or embed it, and keep its alt text.',
  },
  {
    id: 'ui/script-error',
    preset: 'publication',
    severity: 'error',
    summary: 'The compiled runtime threw or logged an error.',
    fix: 'Report this as a compiler issue with the block type and the evidence; a compiled page must never raise a script error.',
  },
  {
    id: 'ui/interaction-failed',
    preset: 'publication',
    severity: 'error',
    summary: 'A control did not change state when activated (tab, disclosure or theme toggle).',
    fix: 'Report this as a compiler issue with the block type and the evidence; check first that the block has the content its control switches to.',
  },
  {
    id: 'ui/no-js-hidden',
    preset: 'publication',
    severity: 'warning',
    summary: 'A block that is visible with JavaScript is hidden when JavaScript is off.',
    fix: 'Content must read without JavaScript; report this as a compiler issue with the block type, or move the content out of a control-only block.',
  },
  {
    id: 'ui/reduced-motion',
    preset: 'publication',
    severity: 'error',
    summary: 'An element still animates or transitions with reduced motion requested.',
    fix: 'Report this as a compiler issue with the block type; reduced motion must yield 0ms transitions. Removing the block motion field avoids it meanwhile.',
  },
  {
    id: 'ui/state-overflow',
    preset: 'publication',
    severity: 'error',
    summary:
      'The page scrolls sideways in a sampled state: another tab, an open disclosure or dialog, a settled live block, or a motion frame (a warning at a motion start or middle frame). Runs only when QGP state sampling is on.',
    fix: 'Shorten or wrap the content that state reveals (a long unbroken word, a wide table or code line in the panel); for motion, use a recipe that moves within the block, or declare the frame intentional in qgp.allow.',
  },
  {
    id: 'ui/state-hidden',
    preset: 'publication',
    severity: 'error',
    summary:
      'Content a sampled state should show is not visible: a selected tab panel, an open dialog, a settled live block, or a block at the end of its motion.',
    fix: 'Report this as a compiler issue with the block type and the state; meanwhile remove the block motion field, which leaves the content static and visible.',
  },
  {
    id: 'ui/state-clipped',
    preset: 'publication',
    severity: 'error',
    summary: 'An open dialog is drawn partly outside the phone viewport.',
    fix: 'Shorten the dialog title and action labels; report the block type as a compiler issue if short content still overflows.',
  },
  {
    id: 'vision/suspect',
    preset: 'publication',
    kind: 'advisory',
    severity: 'warning',
    summary:
      'A vision evaluator the host granted judged a block a DOM check had already flagged as visibly defective. Advisory: it never overrides a DOM finding, a security check or data validation.',
    fix: 'Look at the screenshot of the named check and block; fix the DOM finding on the same block first, which is the primary evidence.',
  },
  {
    id: 'audit/network-request',
    preset: 'publication',
    severity: 'error',
    summary: 'The page tried to make a network request; the audit blocked it.',
    fix: 'Embed the resource or reference a file beside the page; a page opts into network only through policy.network.',
  },
  {
    id: 'audit/scripts-disabled',
    preset: 'publication',
    severity: 'info',
    summary: 'Compiled HTML was audited with JavaScript off, so interaction checks did not run.',
    fix: 'Audit the Page Spec instead of its HTML: the audit compiles the spec itself, so it can run the compiled runtime it trusts.',
  },
  {
    id: 'audit/budget-exceeded',
    preset: 'publication',
    severity: 'error',
    summary:
      'The audit ran out of its time budget; the report covers only the checks that finished.',
    fix: 'Raise the timeout, or audit a smaller page; an incomplete report never counts as a pass.',
  },
  {
    id: 'audit/aborted',
    preset: 'publication',
    severity: 'error',
    summary:
      'The browser stopped the audit (a crash or a closed page); the report covers only the checks that finished.',
    fix: 'Re-run the audit; if it stops again, open the page in a browser and look for the crash it reports.',
  },
  {
    id: 'audit/browser-unavailable',
    preset: 'publication',
    severity: 'error',
    summary: 'The publication preset needs a browser, and none could be launched.',
    fix: 'Install Playwright with Chromium (npm i -D playwright && npx playwright install chromium), or use the quick preset.',
  },
  ...EDITORIAL_RULES,
];

export const UI_RULES: Readonly<Record<string, UiRule>> = Object.fromEntries(
  RULE_LIST.map((rule) => [rule.id, rule]),
);

/** Rule ids in registry order, for listings and docs. */
export const UI_RULE_IDS: readonly string[] = RULE_LIST.map((rule) => rule.id);

export function uiRule(id: string): UiRule {
  const rule = UI_RULES[id];
  if (rule === undefined) throw new Error(`unknown audit-ui rule ${id}`);
  return rule;
}
