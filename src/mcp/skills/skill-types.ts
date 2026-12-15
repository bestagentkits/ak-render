/**
 * Shapes of the skills the MCP servers serve over the Skills extension
 * (`io.modelcontextprotocol/skills`). The bundle is generated from `skills/`
 * by `scripts/generate-skills-module.mjs`; nothing here reads the filesystem.
 */

/** One file of a bundled skill, with the digest and size of its raw bytes. */
export interface BundledSkillFile {
  /** Path relative to the skill directory, `/`-separated. */
  path: string;
  mimeType: string;
  /** `sha256:<64 lowercase hex>` of the file's UTF-8 bytes. */
  digest: string;
  /** Length in bytes of the file's raw content. */
  size: number;
  text: string;
}

/** One skill directory under `skills/`. */
export interface BundledSkill {
  /** The skill name: the directory name and the frontmatter `name`. */
  name: string;
  /** The `SKILL.md` YAML frontmatter, verbatim as JSON. */
  frontmatter: { name: string; description: string; [key: string]: unknown };
  files: readonly BundledSkillFile[];
}
