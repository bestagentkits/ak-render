/**
 * The measured rules of the editorial rubric: which browser checks take an
 * editorial measurement, and the findings each measurement yields. The
 * publication driver calls these only when the editorial rubric is requested.
 */

import type {
  EditorialProbeLocation,
  EditorialProbeOptions,
  EditorialProbeResult,
} from './ui-audit-editorial-probe.js';
import type { UiAuditMode, UiColorScheme, UiFinding } from './ui-audit-report.js';
import { uiFinding } from './ui-audit-report.js';

/** Body text wider than this many characters a line is hard to track back. */
export const MEASURE_MAX = 90;

/** Body text narrower than this on a tablet or desktop breaks into fragments. */
export const MEASURE_MIN = 25;

/** Print text below 7pt (at 96 px to the inch) is not legible on paper. */
export const PRINT_SMALL_TEXT_PX = 9.33;

const MAX_ELEMENTS = 6000;

/** What the editorial probe measures in a check, or undefined for none. */
export function editorialProbeFor(
  width: number,
  scheme: UiColorScheme,
  mode: UiAuditMode,
): EditorialProbeOptions | undefined {
  const none = {
    headings: false,
    measure: false,
    lines: false,
    citations: false,
    maxElements: MAX_ELEMENTS,
  };
  if (mode === 'print' || mode === 'no-js') return { ...none, citations: true };
  if (mode !== 'screen' || scheme !== 'light') return undefined;
  return {
    ...none,
    headings: true,
    measure: width >= 768,
    lines: width === 375 || width === 1440,
    citations: width === 375,
  };
}

type Place = (location: EditorialProbeLocation) => Pick<UiFinding, 'path' | 'nodeId' | 'blockType'>;
type At = Pick<UiFinding, 'viewport' | 'scheme' | 'mode' | 'evidenceRef'>;

/** Findings from one editorial measurement at a viewport `width` px wide. */
export function editorialMeasuredFindings(
  result: EditorialProbeResult,
  width: number,
  at: At,
  place: Place,
): UiFinding[] {
  const findings: UiFinding[] = [];
  const { h1, strongest } = result;
  if (h1 !== undefined && strongest !== undefined && strongest.size >= h1.size) {
    findings.push(
      uiFinding('editorial/weak-h1', {
        message: `a heading is ${strongest.size}px against the h1's ${h1.size}px at ${width}px`,
        ...place(strongest),
        ...at,
        evidence: `h1 ${h1.selector} font-size=${h1.size}px; ${strongest.selector} font-size=${strongest.size}px`,
      }),
    );
  }
  for (const item of result.measure) {
    const wide = item.chars > MEASURE_MAX;
    if (!wide && !(width >= 768 && item.chars < MEASURE_MIN)) continue;
    findings.push(
      uiFinding('editorial/measure', {
        message: `body text runs about ${item.chars} characters a line at ${width}px, ${wide ? `more than ${MEASURE_MAX}` : `fewer than ${MEASURE_MIN}`}`,
        ...place(item),
        ...at,
        evidence: `${item.selector} chars/line=${item.chars} lines=${item.lines}`,
      }),
    );
  }
  for (const item of result.tight) {
    findings.push(
      uiFinding('editorial/tight-line-break', {
        message: `wrapped ${item.heading ? 'heading' : 'text'} has a line-height of ${item.ratio} times its font size`,
        ...place(item),
        ...at,
        evidence: `${item.selector} line-height/font-size=${item.ratio} limit=${item.heading ? 0.9 : 1.3}`,
      }),
    );
  }
  for (const item of result.stranded) {
    findings.push(
      uiFinding('editorial/tight-line-break', {
        message: `the headline's last line is ${item.last}px of a ${item.widest}px measure, a stranded remnant`,
        ...place(item),
        ...at,
        evidence: `${item.selector} last-line=${item.last}px widest-line=${item.widest}px`,
      }),
    );
  }
  return findings;
}

/** Attribution rendered on the phone screen and missing in `other` (print or no-JS). */
export function hiddenCitationFindings(
  screen: EditorialProbeResult['citations'],
  other: EditorialProbeResult['citations'],
  at: At,
  place: Place,
): UiFinding[] {
  const present = new Set(other.map((item) => item.key));
  return screen
    .filter((item) => !present.has(item.key))
    .map((item) =>
      uiFinding('editorial/hidden-citation', {
        message: `attribution shown on screen is missing in ${at.mode === 'print' ? 'print' : 'the page without JavaScript'}`,
        ...place(item),
        ...at,
        evidence: `${item.selector} visible(screen)=true visible(${at.mode})=false`,
      }),
    );
}

/**
 * Print checks measure contrast and small text only for the editorial rubric;
 * they are reported as print legibility, contrast as an error.
 */
export function asPrintLegibility(finding: UiFinding): UiFinding {
  if (finding.mode !== 'print') return finding;
  if (finding.rule !== 'ui/text-contrast' && finding.rule !== 'ui/small-text') return finding;
  const { rule, severity: _severity, fix: _fix, advisory: _advisory, message, ...rest } = finding;
  return uiFinding('editorial/print-legibility', {
    ...rest,
    message: `in print, ${message}`,
    ...(rule === 'ui/text-contrast' ? { severity: 'error' as const } : {}),
  });
}
