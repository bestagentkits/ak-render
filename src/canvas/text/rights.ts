/**
 * What a font's `OS/2.fsType` allows. AK embeds whole files and never subsets.
 * When a file sets several permission bits the most restrictive one wins.
 */
import type { EmbeddingRights } from './types.js';

export function embeddingRights(fsType: number | undefined): EmbeddingRights {
  const refused = (reason: NonNullable<EmbeddingRights['reason']>): EmbeddingRights => ({
    editable: false,
    print: false,
    noSubsetting: fsType !== undefined && (fsType & 0x0100) !== 0,
    reason,
  });
  if (fsType === undefined) return refused('no-os2');
  if (fsType & 0x0002) return refused('restricted');
  if (fsType & 0x0200) return refused('bitmap-only');
  const noSubsetting = (fsType & 0x0100) !== 0;
  if (fsType & 0x0004)
    return { editable: false, print: true, noSubsetting, reason: 'preview-print' };
  return { editable: true, print: true, noSubsetting };
}
