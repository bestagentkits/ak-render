/** What went wrong, in the page's language, with what to do about it. */
import { type MessageKey, t } from './i18n.js';

/** A failure as it arrived: a code, and the technical account of it. */
export interface Problem {
  code: string;
  detail: string;
  /** The file it concerns. */
  file: string;
}

function keyOf({ code, detail }: Problem): MessageKey {
  if (/ENAMETOOLONG/u.test(detail)) return 'errName';
  if (/ENOSPC|EDQUOT/u.test(detail)) return 'errFull';
  if (/EACCES|EPERM|EROFS/u.test(detail)) return 'errDenied';
  if (code === 'DESIGN_BOUNDS' && /too many values/u.test(detail)) return 'errValues';
  switch (code) {
    case 'NAME_TOO_LONG':
      return 'errName';
    case 'DESIGN_PARSE':
      return 'errParse';
    case 'DESIGN_BOUNDS':
      return 'errBounds';
    case 'DESIGN_VERSION':
      return 'errVersion';
    case 'TOO_LARGE':
      return 'errBounds';
    case 'READ_ONLY':
      return 'errReadOnly';
    case 'EXISTS':
      return 'errExists';
    case 'PATH_REFUSED':
      return 'errPath';
    case 'NO_FOLDER':
      return 'errFolder';
    case 'NOT_FOUND':
      return 'errMissing';
    case 'IO':
      return 'errDisk';
    case 'TIMEOUT':
      return 'errSlow';
    case 'STOPPED':
      return 'errStopped';
    default:
      return code.startsWith('DESIGN_') ? 'errDesign' : 'errOther';
  }
}

export const plain = (problem: Problem): string => t(keyOf(problem), { file: problem.file });
