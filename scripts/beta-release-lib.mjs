/**
 * Beta release planning for pushes to `dev`.
 *
 * Pure: no git, filesystem or network. `scripts/beta-release.mjs` gathers the
 * tags and commits; tests pass fixtures.
 *
 * Version rule: the target `X.Y.Z` is the version prepared in package.json when
 * it is ahead of every stable tag; otherwise it is the latest stable tag bumped
 * by the conventional commits since it (`feat` or a breaking change bumps the
 * minor while the package is `0.x`, the major from 1.0; anything else bumps the
 * patch), raised to any beta already cut after that stable tag so the `beta`
 * dist-tag never moves backwards. The beta number continues from the highest
 * existing `vX.Y.Z-beta.N` tag of that target.
 */

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Parse `1.2.3` / `v1.2.3-beta.4`; null when it is not SemVer. */
export function parseVersion(text) {
  const match = SEMVER.exec(String(text).trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

const core = (v) => `${v.major}.${v.minor}.${v.patch}`;

function compareCore(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/** Highest stable (no prerelease) version among the tags, or null. */
export function latestStable(tags) {
  let best = null;
  for (const tag of tags) {
    const v = parseVersion(tag);
    if (!v || v.prerelease !== null) continue;
    if (!best || compareCore(v, best) > 0) best = v;
  }
  return best;
}

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?:\s*(?<subject>.+)$/;

/** Split a commit subject into its conventional-commit parts; null if it is not one. */
export function parseCommit(subject, body = '') {
  const match = HEADER.exec(String(subject).trim());
  if (!match?.groups) return null;
  const { type, scope, bang, subject: text } = match.groups;
  return {
    type,
    scope: scope || null,
    subject: text.trim(),
    breaking: Boolean(bang) || /^BREAKING[ -]CHANGE:/m.test(body),
  };
}

/** `major`, `minor` or `patch` for a list of commits. */
export function bumpLevel(commits, base) {
  const parsed = commits.map((c) => parseCommit(c.subject, c.body)).filter(Boolean);
  const breaking = parsed.some((c) => c.breaking);
  const feature = parsed.some((c) => c.type === 'feat');
  if (breaking) return base.major === 0 ? 'minor' : 'major';
  if (feature) return 'minor';
  return 'patch';
}

function bump(v, level) {
  if (level === 'major') return { major: v.major + 1, minor: 0, patch: 0, prerelease: null };
  if (level === 'minor') return { major: v.major, minor: v.minor + 1, patch: 0, prerelease: null };
  return { major: v.major, minor: v.minor, patch: v.patch + 1, prerelease: null };
}

/**
 * Decide the next beta.
 *
 * @param {{ packageVersion: string, tags: string[], commits: {subject: string, body?: string}[] }} input
 *   `commits` are the commits since the latest stable tag.
 * @returns {{ version: string, tag: string, target: string, number: number, previousBeta: string | null, stable: string | null }}
 */
export function planBeta({ packageVersion, tags, commits }) {
  const pkg = parseVersion(packageVersion);
  if (!pkg) throw new Error(`package.json version is not SemVer: ${packageVersion}`);
  const stable = latestStable(tags);
  // The target never moves backwards: it is the highest of the version prepared
  // in package.json (when ahead of every stable tag), the commit-bumped stable
  // version, and any beta already cut after the latest stable release.
  const candidates = [];
  if (!stable || compareCore(pkg, stable) > 0) candidates.push({ ...pkg, prerelease: null });
  if (stable) candidates.push(bump(stable, bumpLevel(commits, stable)));
  for (const tag of tags) {
    const v = parseVersion(tag);
    if (v && /^beta\.\d+$/.test(v.prerelease ?? '') && (!stable || compareCore(v, stable) > 0)) {
      candidates.push({ ...v, prerelease: null });
    }
  }
  const target = candidates.reduce((a, b) => (compareCore(b, a) > 0 ? b : a));
  const prefix = `${core(target)}-beta.`;
  let highest = 0;
  for (const tag of tags) {
    const name = String(tag).replace(/^v/, '');
    if (!name.startsWith(prefix)) continue;
    const n = Number(name.slice(prefix.length));
    if (Number.isInteger(n) && n > highest) highest = n;
  }
  const number = highest + 1;
  const version = `${prefix}${number}`;
  return {
    version,
    tag: `v${version}`,
    target: core(target),
    number,
    previousBeta: highest > 0 ? `v${prefix}${highest}` : null,
    stable: stable ? `v${core(stable)}` : null,
  };
}

const SECTIONS = [
  ['breaking', 'Breaking changes'],
  ['feat', 'Features'],
  ['fix', 'Bug fixes'],
  ['perf', 'Performance'],
  ['refactor', 'Refactoring'],
  ['docs', 'Documentation'],
  ['test', 'Tests'],
  ['build', 'Build'],
  ['ci', 'CI'],
  ['chore', 'Chores'],
  ['other', 'Other changes'],
];

/**
 * Release notes grouped by conventional-commit type.
 *
 * @param {{ version: string, since: string | null, commits: {sha: string, subject: string, body?: string}[] }} input
 */
export function releaseNotes({ version, since, commits }) {
  const groups = new Map(SECTIONS.map(([key]) => [key, []]));
  for (const commit of commits) {
    const parsed = parseCommit(commit.subject, commit.body);
    const short = String(commit.sha).slice(0, 7);
    if (!parsed) {
      groups.get('other').push(`- ${commit.subject.trim()} (${short})`);
      continue;
    }
    const scope = parsed.scope ? `**${parsed.scope}:** ` : '';
    const line = `- ${scope}${parsed.subject} (${short})`;
    if (parsed.breaking) groups.get('breaking').push(line);
    const key = groups.has(parsed.type) && parsed.type !== 'other' ? parsed.type : 'other';
    groups.get(key).push(line);
  }
  const lines = [
    `Beta prerelease ${version}, published from \`dev\` under the npm \`beta\` dist-tag.`,
    '',
    `Install: \`npm install @bestagentkits/render@${version}\``,
    '',
    since ? `Changes since ${since}:` : 'Changes:',
  ];
  let any = false;
  for (const [key, title] of SECTIONS) {
    const items = groups.get(key);
    if (items.length === 0) continue;
    any = true;
    lines.push('', `### ${title}`, '', ...items);
  }
  if (!any) lines.push('', 'No commits since the previous release.');
  return `${lines.join('\n')}\n`;
}
