/** One local Studio session over one Cloud Docs document. No filesystem path,
 * bearer, workspace selection or arbitrary Cloud endpoint comes from the page.
 */
import { createHash } from 'node:crypto';
import {
  type CloudClientOptions,
  type CloudDocumentAnswer,
  createCloudDocumentsClient,
} from '../../cloud/cloud-documents-client.js';
import { CloudDocumentError } from '../../cloud/cloud-errors.js';
import { parseDesign } from '../../design/parse.js';
import { designHash, serializeDesign } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import type { JsonValue } from '../../json.js';
import type { FileList } from './model/protocol.js';

const hash = (...fields: unknown[]) =>
  createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const rejected = () =>
  new CloudDocumentError('DOC_BAD_REQUEST', 'Expected a Canvas design and its saved revision.');
const parse = (source: unknown) => {
  if (typeof source !== 'string') throw rejected();
  const parsed = parseDesign(source);
  if (!parsed.ok) throw rejected();
  return parsed.document;
};

export function canvasSource(answer: CloudDocumentAnswer) {
  if (!answer.document.canvas || answer.spec === undefined || !answer.revision || !answer.role)
    throw new CloudDocumentError('DOC_FORBIDDEN', 'No access to this design.');
  return {
    design: parse(JSON.stringify(answer.spec)),
    cloud: {
      revision: answer.revision.revision,
      role: answer.role,
      canExport: answer.canExport === true,
    },
  };
}

export function canvasCloud(config: CloudClientOptions, id: string, workspace?: string) {
  if (
    !/^doc_[0-9abcdefghjkmnpqrstvwxyz]{26}$/u.test(id) ||
    (workspace !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(workspace))
  )
    throw rejected();
  const client = createCloudDocumentsClient(config).scoped(workspace, true);
  // Separate draft namespaces even for two keys, origins or workspaces holding
  // byte-identical designs. A new local Studio cannot discover these drafts.
  const folder = hash('canvas-cloud', config.baseUrl, config.token, workspace, id);
  const file = `${id}.akdesign`;
  const read = async (revision?: number) =>
    canvasSource(
      await client.get(id, {
        spec: true,
        ...(revision === undefined ? {} : { revision }),
      }),
    );
  return {
    listing(port: number): FileList {
      return {
        cloud: true,
        root: 'Cloud',
        folder,
        files: [file],
        open: file,
        restart:
          'ak-render canvas cloud studio ' +
          id +
          (workspace ? ` --workspace ${workspace}` : '') +
          ' --port ' +
          port,
      };
    },
    async open(name: unknown) {
      if (name !== file) throw rejected();
      const { design, cloud } = await read();
      return { file, source: serializeDesign(design), revision: designHash(design), cloud };
    },
    async request(path: string, input: Record<string, unknown>) {
      if (path === 'api/presence') return client.presence(id);
      if (path === 'api/reviews') return { reviews: await client.layerReviews(id) };
      if (path === 'api/history') {
        const cursor = input.cursor;
        if (cursor !== undefined && (typeof cursor !== 'string' || !/^\d{1,5}$/u.test(cursor)))
          throw rejected();
        const page = await client.history(id, cursor === undefined ? {} : { cursor });
        return {
          nextCursor: page.nextCursor,
          revisions: page.revisions.map(
            ({ revision, at, changedBlocks, changedFrame, restoredFrom }) => ({
              revision,
              at,
              changedBlocks,
              changedFrame,
              restoredFrom,
            }),
          ),
        };
      }
      if (path === 'api/snapshot' && valid(input.revision)) {
        const { design, cloud } = await read(input.revision);
        if (!cloud.canExport)
          throw new CloudDocumentError('DOC_FORBIDDEN', 'This role cannot export.');
        return { source: serializeDesign(design) };
      }
      const baseRevision = input.cloudBase;
      if (!valid(baseRevision)) throw rejected();
      if (
        path === 'api/comment' &&
        typeof input.layerId === 'string' &&
        typeof input.text === 'string'
      ) {
        const { layerId, text } = input;
        await client.comment(id, {
          baseRevision,
          layerId,
          text,
          idempotencyKey: hash('comment', id, baseRevision, layerId, text),
        });
        return { ok: true };
      }
      if (path === 'api/restore' && valid(input.revision) && input.confirm === true) {
        const revision = input.revision;
        const answer = await client.restore(id, {
          baseRevision,
          revision,
          idempotencyKey: hash('restore', id, baseRevision, revision),
        });
        return { revision: answer.revision?.revision };
      }
      if (path !== 'api/save' || input.file !== file || input.commands !== undefined)
        throw rejected();
      if (input.baseRevision === 'stale') return { conflict: { head: 'stale' } };
      const design = parse(input.document);
      const unlocked = Array.isArray(input.unlocked)
        ? input.unlocked.filter((entry): entry is string => typeof entry === 'string')
        : [];
      try {
        const answer = await client.write(id, {
          baseRevision,
          spec: design as unknown as JsonValue,
          unlocked,
          idempotencyKey: hash('save', id, baseRevision, serializeDesign(design), unlocked),
        });
        if (!answer.revision) throw rejected();
        return { saved: { revision: designHash(design), cloudRevision: answer.revision.revision } };
      } catch (error) {
        if (error instanceof CloudDocumentError && error.code === 'DOC_CONFLICT')
          return {
            conflict: {
              head: String(error.details.currentRevision),
              changed: error.details.changedBlocks ?? [],
              frame: error.details.changedFrame === true,
            },
          };
        throw error;
      }
    },
  };
}

function valid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export type CanvasCloud = ReturnType<typeof canvasCloud>;

export function pushKey(doc: DesignDocument): string {
  return hash('canvas-push', serializeDesign(doc));
}
