/** What the export did to every object, so no loss is silent. */

export type ObjectStatus = 'editable' | 'vector' | 'bitmap' | 'unsupported';
/**
 * `minor`: content is carried, something about it is not. `major`: content is
 * carried and the audience will not see all of it. `critical`: the object
 * itself cannot be carried without an explicit fallback.
 */
export type Loss = 'none' | 'minor' | 'major' | 'critical';

export interface ObjectReport {
  id: string;
  type: string;
  status: ObjectStatus;
  loss: Loss;
  reason: string;
  /** Set when the explicit fallback option replaced or altered the object. */
  fallback?: 'placeholder' | 'unrotated';
}

export interface SlideReport {
  /** 1-based. */
  slide: number;
  id: string;
  hidden: boolean;
  objects: ObjectReport[];
}

export interface ReportNote {
  code: string;
  message: string;
  /** `minor` when content or decoration is dropped, which strict mode refuses. */
  loss: 'none' | 'minor';
}

export interface PptxReport {
  format: 'pptx';
  /** What has not been checked against the real applications. */
  verification: string;
  strict: boolean;
  ok: boolean;
  summary: Record<ObjectStatus, number> & { minor: number; major: number; critical: number };
  /** Deck-wide findings: fonts, notes, hidden slides. */
  deck: ReportNote[];
  slides: SlideReport[];
}

export function summarize(slides: readonly SlideReport[]): PptxReport['summary'] {
  const summary = {
    editable: 0,
    vector: 0,
    bitmap: 0,
    unsupported: 0,
    minor: 0,
    major: 0,
    critical: 0,
  };
  for (const slide of slides) {
    for (const object of slide.objects) {
      summary[object.status] += 1;
      if (object.loss !== 'none') summary[object.loss] += 1;
    }
  }
  return summary;
}
