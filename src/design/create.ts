import { DESIGN_FORMAT, DESIGN_VERSION, type DesignDocument } from './types.js';

export function emptyDesign(id: string, name?: string): DesignDocument {
  return {
    format: DESIGN_FORMAT,
    version: DESIGN_VERSION,
    id,
    ...(name === undefined ? {} : { name }),
    children: [],
    nodes: {},
  };
}
