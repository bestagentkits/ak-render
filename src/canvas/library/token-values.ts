/** Whether a token value is one a design accepts, by the design's own rules. */

import type { Token } from '../../design/types.js';
import { validateDesign } from '../../design/validate.js';

/** The first problem a design with these tokens has, or undefined. */
export function tokenProblem(tokens: Record<string, Token>): string | undefined {
  return validateDesign({
    format: 'akdesign',
    version: 1,
    id: 'tokens',
    children: [],
    nodes: {},
    tokens,
  }).find((d) => d.severity === 'error' || d.code === 'DESIGN_UNKNOWN')?.message;
}

export function isTokenValue(type: Token['type'], value: unknown): value is string | number {
  return tokenProblem({ t: { type, value: value as string } }) === undefined;
}
