/**
 * Which local Chromium to drive. Export and the visual audit share this, so a
 * machine that can export a page can audit it too. Nothing is ever downloaded:
 * an explicit path, `AK_RENDER_CHROMIUM`, an installed Chrome or Edge, or a
 * Chromium Playwright already manages.
 */

import { statSync } from 'node:fs';
import { join } from 'node:path';

export interface BrowserCandidate {
  source: 'flag' | 'env' | 'installed' | 'playwright';
  path: string;
  exists: boolean;
}

function installedPaths(): string[] {
  const env = process.env;
  if (process.platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(
      (root): root is string => typeof root === 'string' && root !== '',
    );
    return roots.flatMap((root) => [
      join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]);
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
}

async function playwrightPath(): Promise<string | undefined> {
  for (const specifier of ['playwright-core', 'playwright', '@playwright/test']) {
    try {
      const loaded = (await import(specifier)) as { chromium?: { executablePath(): string } };
      const path = loaded.chromium?.executablePath();
      if (typeof path === 'string' && path !== '') return path;
    } catch {
      // Not installed; try the next package.
    }
  }
  return undefined;
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Every browser that would be considered, in preference order. */
export async function browserCandidates(explicit?: string): Promise<BrowserCandidate[]> {
  const candidates: BrowserCandidate[] = [];
  if (explicit !== undefined)
    candidates.push({ source: 'flag', path: explicit, exists: isFile(explicit) });
  const fromEnv = process.env.AK_RENDER_CHROMIUM;
  if (fromEnv !== undefined && fromEnv !== '') {
    candidates.push({ source: 'env', path: fromEnv, exists: isFile(fromEnv) });
  }
  for (const path of installedPaths())
    candidates.push({ source: 'installed', path, exists: isFile(path) });
  const managed = await playwrightPath();
  if (managed !== undefined)
    candidates.push({ source: 'playwright', path: managed, exists: isFile(managed) });
  return candidates;
}

/**
 * The browser to drive, or undefined when this machine has none. A browser the
 * caller named (flag or environment) is used or reported, never replaced.
 */
export async function findBrowser(explicit?: string): Promise<BrowserCandidate | undefined> {
  const candidates = await browserCandidates(explicit);
  const named = candidates[0];
  if (named !== undefined && (named.source === 'flag' || named.source === 'env') && !named.exists) {
    throw new Error(`no browser at ${named.path} (${named.source})`);
  }
  return candidates.find((candidate) => candidate.exists);
}
