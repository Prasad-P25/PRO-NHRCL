import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';
import { db } from '../database/connection';

export class AppError extends Error {
  statusCode: number;
  isOperational: boolean;

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Persist a genuine server failure to error_logs (the built-in error recorder).
 * Fire-and-forget + self-catching: a logging failure must NEVER affect the
 * response or throw (e.g. if the DB itself is down). Only real failures land here
 * (status >= 500); expected 4xx (auth/validation) are not recorded.
 */
function recordServerError(err: Error, req: Request, statusCode: number) {
  const user = (req as any).user;
  db.query(
    `INSERT INTO error_logs (source, message, stack, status_code, method, url, user_id, user_name, ip_address, user_agent)
     VALUES ('backend', $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      err.message?.slice(0, 4000) ?? null,
      err.stack?.slice(0, 8000) ?? null,
      statusCode,
      req.method,
      req.originalUrl?.slice(0, 1000) ?? null,
      user?.id ?? null,
      user?.name ?? null,
      req.ip ?? null,
      req.headers['user-agent']?.slice(0, 1000) ?? null,
    ]
  ).catch(() => {
    /* never let error logging break error handling */
  });
}

export const errorHandler = (
  err: Error | AppError,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  let statusCode = 500;
  let message = 'Internal server error';

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    message = err.message;
  } else if (
    // A JWT problem is an auth failure, not a server error. Any handler that lets
    // a raw jsonwebtoken error reach here (e.g. /auth/refresh calling jwt.verify)
    // must return 401, not a misleading 500. Match by name to avoid depending on
    // a specific jsonwebtoken module instance for `instanceof`.
    err.name === 'TokenExpiredError' ||
    err.name === 'JsonWebTokenError' ||
    err.name === 'NotBeforeError'
  ) {
    statusCode = 401;
    message = err.name === 'TokenExpiredError'
      ? 'Session expired. Please log in again.'
      : 'Invalid token';
  } else if (
    // Body-parser (and similar) errors carry their own client status, e.g. a
    // malformed JSON body is `entity.parse.failed` with status 400. Honor it so
    // a bad request stays a 4xx instead of masquerading as a server 500 (which
    // would also wrongly land in error_logs).
    typeof (err as any).status === 'number' &&
    (err as any).status >= 400 &&
    (err as any).status < 500
  ) {
    statusCode = (err as any).status;
    message = err.message || 'Bad request';
  } else if (
    typeof (err as any).statusCode === 'number' &&
    (err as any).statusCode >= 400 &&
    (err as any).statusCode < 500
  ) {
    statusCode = (err as any).statusCode;
    message = err.message || 'Bad request';
  }

  logger.error(`${statusCode} - ${message} - ${req.originalUrl} - ${req.method} - ${req.ip}`);

  // Always log the stack for real server errors (previously dev-only, which left
  // production 500s undiagnosable), and record them to the built-in error log.
  if (statusCode >= 500) {
    if (err.stack) logger.error(err.stack);
    recordServerError(err, req, statusCode);
  }

  const isDevelopment = process.env.NODE_ENV === 'development';

  res.status(statusCode).json({
    success: false,
    message,
    ...(isDevelopment ? { stack: err.stack } : {}),
  });
};
