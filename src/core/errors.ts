export class AppError extends Error {
  status: number;
  code: string;
  /** Extra response headers (e.g. Retry-After on 429). */
  headers?: Record<string, string>;
  constructor(status: number, code: string, message: string, headers?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}
export const badRequest = (m: string) => new AppError(400, 'bad_request', m);
export const unauthorized = (m = 'Unauthorized') => new AppError(401, 'unauthorized', m);
export const forbidden = (m = 'Forbidden') => new AppError(403, 'forbidden', m);
export const notFound = (m = 'Not found') => new AppError(404, 'not_found', m);
export const conflict = (m: string) => new AppError(409, 'conflict', m);
