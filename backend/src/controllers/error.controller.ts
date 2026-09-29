import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { db } from '../database/connection';
import { AuthRequest } from '../middleware/auth';
import { getJwtSecret } from '../config/jwt';

export class ErrorController {
  /**
   * Super-Admin view of recorded errors (backend 500s + frontend crashes).
   * Filter by ?source=backend|frontend. Paginated, newest first.
   */
  getErrors = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? '30'), 10) || 30));
      const offset = (page - 1) * pageSize;
      const source = req.query.source ? String(req.query.source) : null;

      const where = source ? 'WHERE source = $1' : '';
      const filterParams = source ? [source] : [];

      const countResult = await db.query(`SELECT COUNT(*) AS count FROM error_logs ${where}`, filterParams);
      const total = parseInt(countResult.rows[0].count, 10);

      const result = await db.query(
        `SELECT * FROM error_logs ${where}
         ORDER BY created_at DESC
         LIMIT $${filterParams.length + 1} OFFSET $${filterParams.length + 2}`,
        [...filterParams, pageSize, offset]
      );

      res.json({
        success: true,
        data: result.rows.map((r) => ({
          id: r.id,
          source: r.source,
          message: r.message,
          stack: r.stack,
          statusCode: r.status_code,
          method: r.method,
          url: r.url,
          userId: r.user_id,
          userName: r.user_name,
          ipAddress: r.ip_address,
          userAgent: r.user_agent,
          createdAt: r.created_at,
        })),
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Record a FRONTEND crash reported by the client (ErrorBoundary / global window
   * handlers). Public (a crash may happen anywhere), but best-effort attributes
   * the user from the bearer token if one is present. Always responds 204 — a
   * failure to record a crash must never itself surface as an error to the user.
   */
  recordClientError = async (req: Request, res: Response) => {
    try {
      const { message, stack, url, userAgent } = req.body || {};

      // Best-effort user attribution (do not fail if the token is missing/invalid)
      let userId: number | null = null;
      let userName: string | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith('Bearer ')) {
        try {
          const decoded = jwt.verify(authHeader.split(' ')[1], getJwtSecret()) as { userId: number };
          userId = decoded.userId;
          const u = await db.query('SELECT name FROM users WHERE id = $1', [userId]);
          userName = u.rows[0]?.name ?? null;
        } catch {
          /* anonymous crash report — fine */
        }
      }

      await db.query(
        `INSERT INTO error_logs (source, message, stack, url, user_id, user_name, ip_address, user_agent)
         VALUES ('frontend', $1, $2, $3, $4, $5, $6, $7)`,
        [
          typeof message === 'string' ? message.slice(0, 4000) : null,
          typeof stack === 'string' ? stack.slice(0, 8000) : null,
          typeof url === 'string' ? url.slice(0, 1000) : null,
          userId,
          userName,
          req.ip ?? null,
          typeof userAgent === 'string' ? userAgent.slice(0, 1000) : (req.headers['user-agent']?.slice(0, 1000) ?? null),
        ]
      );
    } catch {
      /* swallow — never turn a crash report into another error */
    }
    res.status(204).end();
  };
}
