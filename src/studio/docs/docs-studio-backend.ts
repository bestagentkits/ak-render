/**
 * What Docs Studio asks of a store that is not the folder of files it serves
 * by default. The server keeps the address, Host, Origin and session checks;
 * a backend answers only requests that passed them.
 */

export type StudioReply =
  | { json: unknown }
  /** A page framed by the app, such as the preview of a version. */
  | { view: string }
  | { download: { filename: string; html: string } };

export interface DocsStudioBackend {
  /** A GET `api/*` route; undefined when the backend has no such route. */
  get(route: string, query: URLSearchParams): Promise<StudioReply | undefined>;
  /** The editable page of a document, marked with the app it saves through. */
  page(id: string, origin: string, language: string | null): Promise<string>;
  /** A POST `api/*` route; its reply is sent as JSON. */
  post(route: string, body: Record<string, unknown>): Promise<unknown>;
  /** The HTTP status of an error the backend throws, when it is one of its own. */
  errorStatus(error: unknown): { status: number; code: string; retryAfter?: number } | undefined;
}
