// How a pull request relates to an issue, decided from text only (no network).

const KEYWORDS = '(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)';

/**
 * 'closes' when the PR title or body uses a closing keyword for the issue,
 * including lists (`Closes #12`, `fixes owner/repo#12`, `Closes #11, #12 and
 * #13`); 'branch' when the head branch follows `<type>/<issue>-<slug>`;
 * 'refs' for a partial reference (`Refs #12`, `Part of #12`); else 'mention'.
 */
export function linkKind(pr, issueNumber, repoFullName) {
  const text = `${pr.title ?? ''}\n${pr.body ?? ''}`;
  const one = `(?:${escapeRegExp(repoFullName)})?#\\d+`;
  const list = `${one}(?:\\s*(?:,|&|\\band\\b)\\s*${one})*`;
  const refsIn = (keywords) => {
    const re = new RegExp(`\\b${keywords}:?\\s+(${list})`, 'gi');
    return [...text.matchAll(re)].some((m) =>
      [...m[1].matchAll(/#(\d+)/g)].some((n) => Number(n[1]) === issueNumber),
    );
  };
  if (refsIn(KEYWORDS)) return 'closes';
  if (new RegExp(`^[\\w.-]+/${issueNumber}-`).test(pr.headRef ?? '')) return 'branch';
  if (refsIn('(?:refs?|part of|partially|relates to)')) return 'refs';
  return 'mention';
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whether `sha` is an ancestor of (or equal to) the head of a compare
 * `sha...branch`, from the compare endpoint's status. null when unknown.
 */
export function ancestryFromCompare(compare) {
  if (!compare || typeof compare.status !== 'string') return null;
  if (compare.status === 'identical') return true;
  if (compare.status === 'ahead') return compare.behind_by === 0;
  return false;
}
