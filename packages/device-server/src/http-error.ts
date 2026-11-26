/**
 * HTTP error raised by request validation and route handlers. The error handler
 * turns `statusCode`/`code`/`message` into the API envelope and includes `data`
 * when a caller attaches extra context (for example a conflict payload).
 */
export class HttpError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly data?: Readonly<Record<string, unknown>>) {
    super(message);
  }
}
