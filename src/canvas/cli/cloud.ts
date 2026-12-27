/** Cloud collaboration is reached only by naming this command. */
import { randomUUID } from 'node:crypto';
import { cloudConfigFromEnv } from '../../cloud/cloud-config.js';
import { createCloudDocumentsClient } from '../../cloud/cloud-documents-client.js';
import { CloudDocumentError } from '../../cloud/cloud-errors.js';
import { parseDesign } from '../../design/parse.js';
import { serializeDesign } from '../../design/serialize.js';
import type { JsonValue } from '../../json.js';
import { canvasCloud, canvasSource, pushKey } from '../studio/studio-cloud.js';
import { nodeIo, readDesignFile, StudioFileError } from '../studio/studio-files.js';
import { startCanvasCloudStudio } from '../studio/studio-server.js';
import type { CanvasCliFlags, CanvasCliIo } from './index.js';
import { defaultPort } from './studio.js';

export const CLOUD_USAGE = [
  'ak-render canvas cloud push <file.akdesign> [--new | --to <id> --base <revision>]',
  'ak-render canvas cloud list',
  'ak-render canvas cloud studio <id> [--port <n>]',
  'ak-render canvas cloud pull <id> --out <copy.akdesign> [--revision <n>]',
  'ak-render canvas cloud grant <id> <user> <viewer|reviewer|editor> --yes',
  'ak-render canvas cloud revoke <id> <user> --yes',
]
  .map((s) => `${s} [--workspace <id>] [--json]`)
  .join('\n  ');

class Usage extends Error {}
function parse(args: string[], flags: CanvasCliFlags) {
  const [action, ...rest] = args;
  if (!action || !['push', 'studio', 'list', 'pull', 'grant', 'revoke'].includes(action))
    throw new Usage();
  const allowed = [
    '--json',
    '--workspace',
    ...(action === 'studio'
      ? ['--port']
      : action === 'pull'
        ? ['--out', '--revision']
        : action === 'push'
          ? ['--to', '--base', '--new']
          : action === 'list'
            ? []
            : ['--yes']),
  ];
  if (flags.dryRun || flags.given?.some((flag) => !allowed.includes(flag))) throw new Usage();
  const options = new Map<string, string>();
  const words = [];
  for (let i = 0; i < rest.length; i++) {
    const value = rest[i] as string;
    if (!value.startsWith('-')) {
      words.push(value);
      continue;
    }
    if (!allowed.includes(value) || options.has(value)) throw new Usage();
    const param = value === '--new' || value === '--yes' ? 'true' : rest[++i];
    if (!param || param.startsWith('-')) throw new Usage();
    options.set(value, param);
  }
  const workspace = options.get('--workspace');
  if (workspace !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(workspace))
    throw new Usage();
  const n = action === 'list' ? 0 : action === 'grant' ? 3 : action === 'revoke' ? 2 : 1;
  if (n !== words.length) throw new Usage();
  const [target = '', user = '', role = ''] = words;
  const to = options.get('--to'),
    base = options.get('--base'),
    revision = options.get('--revision');
  if (
    (options.has('--new') && to) ||
    (to === undefined) !== (base === undefined) ||
    (base !== undefined && !/^[1-9]\d{0,5}$/u.test(base)) ||
    (revision !== undefined && !/^[1-9]\d{0,5}$/u.test(revision))
  )
    throw new Usage();
  if (action === 'grant' && !['viewer', 'reviewer', 'editor'].includes(role)) throw new Usage();
  if (action === 'push' && !target.endsWith('.akdesign')) throw new Usage();
  if (action === 'pull' && !flags.out?.endsWith('.akdesign')) throw new Usage();
  if (flags.port !== undefined && (!/^\d{1,5}$/u.test(flags.port) || Number(flags.port) > 65535))
    throw new Usage();
  if (action === 'grant' || action === 'revoke') {
    if (!options.has('--yes')) throw new Usage();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/u.test(user)) throw new Usage();
  }
  return { action, workspace, target, user, role, to, base, revision, fresh: options.has('--new') };
}

export async function cloudCommand(
  args: string[],
  io: CanvasCliIo,
  flags: CanvasCliFlags,
): Promise<number> {
  try {
    const { action, workspace, target, user, role, to, base, revision, fresh } = parse(args, flags);
    const config = cloudConfigFromEnv();
    const client = createCloudDocumentsClient(config).scoped(workspace, true);
    const print = (result: unknown) => {
      io.stdout(`${JSON.stringify(result)}\n`);
      return 0;
    };
    if (action === 'list') {
      const found = [];
      let cursor: string | undefined;
      for (let n = 0; n < 50; n++) {
        const page = await client.list({
          ...(workspace ? { workspaceId: workspace } : {}),
          ...(cursor ? { cursor } : {}),
        });
        for (const row of page.documents)
          if (row.canvas)
            found.push({ id: row.documentId, title: row.title, revision: row.headRevision });
        cursor = page.nextCursor;
        if (cursor === undefined) break;
      }
      if (cursor !== undefined)
        throw new CloudDocumentError(
          'BAD_RESPONSE',
          'Cloud returned too many pages. No partial list is shown.',
        );
      return print({ documents: found });
    }
    if (action === 'push') {
      const parsed = parseDesign(readDesignFile(target));
      if (!parsed.ok) throw new Usage('Invalid .akdesign file');
      const spec = parsed.document as unknown as JsonValue;
      const key = pushKey(parsed.document);
      const answer =
        to === undefined
          ? await client.create({ spec, idempotencyKey: fresh ? randomUUID() : key })
          : await client.write(to, {
              spec,
              baseRevision: Number(base),
              idempotencyKey: `${base}-${key}`,
            });
      const id = answer.document.documentId;
      if (
        answer.document.deletedAt ||
        (workspace
          ? answer.document.owner?.workspaceId !== workspace
          : answer.document.owner?.kind !== 'personal')
      )
        throw new CloudDocumentError(
          'DOC_NOT_FOUND',
          'That upload has moved or been deleted. Check its location, or use --new to upload a separate design.',
        );
      if (!answer.document.canvas)
        throw new CloudDocumentError('BAD_RESPONSE', 'Cloud did not confirm a design.');
      if (!answer.revision && answer.document.headRevision !== 1)
        throw new CloudDocumentError(
          'DOC_CONFLICT',
          'A previous upload already exists as ' +
            id +
            '. Pull its newer revision or use --new for a separate copy.',
        );
      return print({ id, revision: answer.document.headRevision });
    }
    const cloud = canvasCloud(config, target, workspace);
    if (action === 'pull') {
      const answer = await client.get(target, {
        spec: true,
        ...(revision ? { revision: Number(revision) } : {}),
      });
      const { design, cloud: info } = canvasSource(answer);
      if (!info.canExport)
        throw new CloudDocumentError('DOC_FORBIDDEN', 'This role cannot export.');
      nodeIo.create(flags.out as string, serializeDesign(design));
      return print({ id: target, revision: info.revision, file: flags.out });
    }
    if (action === 'studio') {
      await client.presence(target);
      const studio = await startCanvasCloudStudio(
        cloud,
        flags.port === undefined ? defaultPort(cloud.listing(0).folder) : Number(flags.port),
      );
      io.stdout(
        flags.json
          ? `${JSON.stringify({ url: studio.url, port: studio.port })}\n`
          : `Canvas Studio · Cloud\n  ${studio.url}\nPress Ctrl-C to stop.\n`,
      );
      const stop = () => {
        void studio.close().then(() => process.exit(0));
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      return 0;
    }
    // A document grant belongs to a person. No agent permission is created.
    if (action === 'grant') {
      if (role !== 'viewer' && role !== 'reviewer' && role !== 'editor') throw new Usage();
      await client.grant(target, user, role);
    } else await client.revoke(target, user);
    return print({ id: target, action, ok: true });
  } catch (error) {
    const usage = error instanceof Usage;
    const message =
      error instanceof CloudDocumentError || error instanceof StudioFileError
        ? error.message
        : usage
          ? `${error.message}\n  ${CLOUD_USAGE}`
          : (error as NodeJS.ErrnoException).code === 'EEXIST'
            ? 'The output already exists. Choose another name.'
            : 'Canvas Cloud could not finish. Check the connection, path and port.';
    io.stderr(`ak-render: ${message}\n`);
    return usage ? 2 : 1;
  }
}
