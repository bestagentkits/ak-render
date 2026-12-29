/**
 * The Skills extension (`io.modelcontextprotocol/skills`, beta, against base
 * revision 2026-07-28): `skills/list`, `skills/get` and the Resources methods
 * that serve the skill files as `skill://<name>/<path>`.
 *
 * Every answer comes from the generated bundle: `mcp-skills/` holds each
 * surface's `SKILL.md`, and the reference files are byte-for-byte those of
 * `skills/`. The module is pure data plus Web-standard code: the
 * Worker bundles it as is. `resources/directory/read` is not offered (the
 * capability's `directoryRead` stays unset): every skill here carries a
 * complete manifest, so a directory read would add nothing.
 */

import type { BundledSkill } from './skill-types.js';
import { BUNDLED_REMOTE_SKILLS, BUNDLED_SKILLS } from './skills.generated.js';

/** The extension identifier a server declares in `server/discover`. */
export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills';

/** The skills the stdio server serves: every skill under `skills/`, for local tools. */
export const SERVED_SKILLS: readonly BundledSkill[] = BUNDLED_SKILLS;

/** The same skills as the hosted server serves them: no files and no shell. */
export const REMOTE_SKILLS: readonly BundledSkill[] = BUNDLED_REMOTE_SKILLS;

/** Methods this module answers. */
export const SKILL_METHODS = [
  'skills/list',
  'skills/get',
  'resources/list',
  'resources/templates/list',
  'resources/read',
] as const;
export type SkillMethod = (typeof SKILL_METHODS)[number];

export function isSkillMethod(method: string): method is SkillMethod {
  return (SKILL_METHODS as readonly string[]).includes(method);
}

/** `skill://<skill-path>/<file-path>`; the skill path is the skill name here. */
export function skillFileUri(skill: Pick<BundledSkill, 'name'>, path: string): string {
  return `skill://${skill.name}/${path}`;
}

/** One `SkillResource` of a skill entry. */
export interface SkillResourceEntry {
  uri: string;
  digest: string;
  size: number;
}

/** A `Skill` entry, as `skills/list` and `skills/get` return it. */
export interface SkillEntry {
  uri: string;
  frontmatter: BundledSkill['frontmatter'];
  resources: SkillResourceEntry[];
}

/** The entry of one skill: its `SKILL.md` URI, frontmatter and complete file manifest. */
export function skillEntry(skill: BundledSkill): SkillEntry {
  return {
    uri: skillFileUri(skill, 'SKILL.md'),
    frontmatter: skill.frontmatter,
    resources: skill.files.map((file) => ({
      uri: skillFileUri(skill, file.path),
      digest: file.digest,
      size: file.size,
    })),
  };
}

/** An answer: a result body (cache hints are the caller's), or an Invalid params error. */
export type SkillMethodOutcome =
  | { kind: 'result'; result: Record<string, unknown> }
  | { kind: 'invalid'; message: string };

const invalid = (message: string): SkillMethodOutcome => ({ kind: 'invalid', message });

/** A caller-supplied URI as an error message quotes it: a string, at most 200 characters. */
const quoted = (uri: unknown): string => String(uri).slice(0, 200);
const result = (body: Record<string, unknown>): SkillMethodOutcome => ({
  kind: 'result',
  result: body,
});

/** The skill and file a `skill://` URI names, when this server serves it. */
function lookup(skills: readonly BundledSkill[], uri: unknown) {
  if (typeof uri !== 'string') return undefined;
  for (const skill of skills) {
    const prefix = `skill://${skill.name}/`;
    if (!uri.startsWith(prefix)) continue;
    const file = skill.files.find((candidate) => candidate.path === uri.slice(prefix.length));
    if (file !== undefined) return { skill, file };
  }
  return undefined;
}

/**
 * Answer one Skills-extension or Resources method. Every listing fits one
 * page, so a request that carries a cursor names a page that does not exist
 * and is refused as invalid params.
 */
export function answerSkillMethod(
  method: SkillMethod,
  params: Record<string, unknown>,
  skills: readonly BundledSkill[],
): SkillMethodOutcome {
  const paged = method !== 'skills/get' && method !== 'resources/read';
  if (paged && params.cursor !== undefined) {
    return invalid('invalid cursor');
  }
  switch (method) {
    case 'skills/list':
      return result({ skills: skills.map(skillEntry) });
    case 'skills/get': {
      const found = lookup(skills, params.uri);
      if (found === undefined || found.file.path !== 'SKILL.md') {
        return invalid(`not a skill served here: ${quoted(params.uri)}`);
      }
      return result({ skill: skillEntry(found.skill) });
    }
    case 'resources/list':
      return result({
        resources: skills.flatMap((skill) =>
          skill.files.map((file) => ({
            uri: skillFileUri(skill, file.path),
            name: file.path === 'SKILL.md' ? skill.name : file.path,
            ...(file.path === 'SKILL.md' ? { description: skill.frontmatter.description } : {}),
            mimeType: file.mimeType,
            size: file.size,
          })),
        ),
      });
    case 'resources/templates/list':
      return result({ resourceTemplates: [] });
    case 'resources/read': {
      const found = lookup(skills, params.uri);
      if (found === undefined) return invalid(`resource not found: ${quoted(params.uri)}`);
      return result({
        contents: [
          {
            uri: skillFileUri(found.skill, found.file.path),
            mimeType: found.file.mimeType,
            text: found.file.text,
          },
        ],
      });
    }
  }
}
