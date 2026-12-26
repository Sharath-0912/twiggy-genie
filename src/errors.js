// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code, message, details) => new AppError(400, code, message, details);
export const unauthorized = (message = 'A valid bearer token is required.') =>
  new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message) => new AppError(403, 'FORBIDDEN', message);
export const notFound = (what) => new AppError(404, 'NOT_FOUND', `${what} was not found.`);
export const conflict = (code, message, details) => new AppError(409, code, message, details);
