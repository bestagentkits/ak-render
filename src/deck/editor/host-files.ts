/**
 * The files beside a deck that its widgets draw (3D models and point clouds),
 * already read by a host that owns the folder, such as Docs Studio. The editor
 * page cannot read files, so the host puts what the resolvers answered into the
 * page and the compiler the page carries answers from there. The deck source
 * keeps its relative paths. Browser-safe.
 */

import type { RenderOptions } from '../../render/render.js';

type ModelResolver = NonNullable<RenderOptions['modelResolver']>;
type PointCloudResolver = NonNullable<RenderOptions['pointCloudResolver']>;

export interface HostFiles {
  models: Record<string, ReturnType<ModelResolver>>;
  clouds: Record<string, ReturnType<PointCloudResolver>>;
}

export const isEmptyHostFiles = (files: HostFiles): boolean =>
  Object.keys(files.models).length === 0 && Object.keys(files.clouds).length === 0;

const unread = (reference: string, path: string) => ({
  diagnostics: [
    {
      code: 'SPEC_VALIDATION_ERROR' as const,
      severity: 'error' as const,
      path,
      message: `"${reference}" was not read with this page; reload it`,
    },
  ],
});

export function hostResolvers(files: HostFiles) {
  return {
    modelResolver: ((reference, path) =>
      files.models[reference] ?? unread(reference, path)) satisfies ModelResolver,
    pointCloudResolver: ((reference, path) =>
      files.clouds[reference] ?? unread(reference, path)) satisfies PointCloudResolver,
  };
}

/** Resolvers that answer as `real` does and keep each good answer. */
export function recordingResolvers(real: {
  modelResolver: ModelResolver;
  pointCloudResolver: PointCloudResolver;
}) {
  const files: HostFiles = { models: {}, clouds: {} };
  return {
    files,
    modelResolver: ((reference, path, policy) => {
      const result = real.modelResolver(reference, path, policy);
      if (result.asset !== undefined) files.models[reference] ??= result;
      return result;
    }) satisfies ModelResolver,
    pointCloudResolver: ((reference, path) => {
      const result = real.pointCloudResolver(reference, path);
      if (result.cloud !== undefined) files.clouds[reference] ??= result;
      return result;
    }) satisfies PointCloudResolver,
  };
}
