/** The compiler bundle an editable page carries, built in memory. */
export function buildEditorCompiler(): Promise<string>;

/** The deck compiler bundle an editable deck carries, built in memory. */
export function buildDeckEditorCompiler(): Promise<string>;

/** One built script, and the source files whose code is in it. */
export interface BuiltPart {
  code: string;
  files: string[];
}

/** The compiler, and the part of it that draws canvas frames. */
export function buildEditorCompilerParts(): Promise<{ compiler: BuiltPart; canvas: BuiltPart }>;

/** The browser runtime in an editable Canvas. */
export function buildCanvasEditor(): Promise<string>;
