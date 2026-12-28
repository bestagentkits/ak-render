/** Same Save As contract as the page and deck editors. Each click asks for
 * a fresh destination. No handle or permission survives this call. */
interface Target {
  name?: string;
  getFile(): Promise<{ size: number }>;
  createWritable(): Promise<FileSystemWritableFileStream>;
  queryPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
}
type Picker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<Target>;

function picker() {
  return (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker;
}

export function canPick() {
  return typeof picker() === 'function';
}

export function stem() {
  const name = location.pathname.split('/').at(-1) ?? 'canvas';
  let text = name;
  try {
    text = decodeURIComponent(name);
  } catch {
    /* Keep the encoded name. */
  }
  return (
    text
      .replace(/\.html?$/iu, '')
      .replace(/[^\p{Letter}\p{Number} ._-]+/gu, '-')
      .slice(0, 64) || 'canvas'
  );
}

export function download(name: string, content: string, type = 'text/html') {
  const link = document.createElement('a');
  if (!('download' in link) || typeof URL.createObjectURL !== 'function')
    throw new Error(
      'Downloads are unavailable. Open this file in a browser that supports file downloads.',
    );
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return `Download requested for ${name}. Check your downloads before closing this tab.`;
}

async function write(target: Target, html: string) {
  const stream = await target.createWritable();
  try {
    await stream.write(html);
    await stream.close();
  } catch (error) {
    try {
      await stream.abort();
    } catch {
      /* Preserve the original refusal. */
    }
    throw error;
  }
}

export async function saveCopy(name: string, html: string) {
  const fallback = (reason: string) => `${reason} ${download(name, html)}`;
  const pick = picker();
  if (typeof pick !== 'function') return fallback('The file picker is unavailable.');
  try {
    const target = await pick.call(window, {
      suggestedName: name,
      types: [{ description: 'HTML', accept: { 'text/html': ['.html', '.htm'] } }],
    });
    let state = (await target.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
    if (state === 'prompt')
      state = (await target.requestPermission?.({ mode: 'readwrite' })) ?? 'denied';
    if (state !== 'granted') return fallback('Write permission was denied.');
    // A copy is independent. Never overwrite the open file or other work.
    if ((await target.getFile()).size !== 0)
      return fallback('That file already has content. It was left unchanged.');
    await write(target, html);
    return `Saved a new editable copy as ${target.name ?? name}.`;
  } catch (error) {
    const kind = (error as { name?: string } | null)?.name;
    if (kind === 'AbortError') return 'Save cancelled. Your edits are still here.';
    return fallback(
      kind === 'NotAllowedError'
        ? 'Write permission was denied.'
        : 'Could not write the selected file.',
    );
  }
}
