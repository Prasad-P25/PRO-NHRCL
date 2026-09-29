import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import dotenv from 'dotenv';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { apiLimiter } from './middleware/rateLimiter';
import authRoutes from './routes/auth.routes';
import userRoutes from './routes/user.routes';
import projectRoutes from './routes/project.routes';
import packageRoutes from './routes/package.routes';
import categoryRoutes from './routes/category.routes';
import auditRoutes from './routes/audit.routes';
import capaRoutes from './routes/capa.routes';
import followupRoutes from './routes/followup.routes';
import kpiRoutes from './routes/kpi.routes';
import dashboardRoutes from './routes/dashboard.routes';
import reportRoutes from './routes/report.routes';
import maturityRoutes from './routes/maturity.routes';
import roleRoutes from './routes/role.routes';
import notificationRoutes from './routes/notification.routes';
import scheduledReportRoutes from './routes/scheduled-report.routes';
import activityRoutes from './routes/activity.routes';
import errorRoutes from './routes/error.routes';
import programmeRoutes from './routes/programme.routes';
import analyticsRoutes from './routes/analytics.routes';
import sectionRoutes from './routes/section.routes';
import { db } from './database/connection';
import { logger } from './utils/logger';
import { startCapaReminderJob } from './jobs/capaReminder';
import { startReportSchedulerJob } from './jobs/reportScheduler';
import { getJwtSecret } from './config/jwt';

// Load backend/.env by ABSOLUTE path so it works regardless of the process's
// working directory — important when the app runs as a Windows service (whose
// cwd is not the backend folder). Compiled file lives at backend/dist/index.js,
// so ../.env resolves to backend/.env.
dotenv.config({ path: require('path').join(__dirname, '..', '.env') });

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception:', error);
  process.exit(1);
});

const app = express();
const PORT = process.env.PORT || 5000;

// Trust proxy for Cloudflare/reverse proxy (fixes rate limiter warnings)
app.set('trust proxy', 1);

// Middleware
app.use(helmet());
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000').split(',');
app.use(cors({
  // Allowlist in every environment — reflecting arbitrary origins with
  // credentials is unsafe if NODE_ENV is ever left unset on a deployed box
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  exposedHeaders: ['Content-Disposition'],
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(requestLogger);

// Serve uploaded evidence files statically. These are loaded by the frontend on
// a different subdomain, so override Helmet's default same-origin resource policy
// (filenames are unguessable random hex, so they're not publicly enumerable).
app.use(
  '/uploads',
  (req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  },
  express.static(path.join(__dirname, '../uploads'))
);

// Rate limiting - apply to all API routes
app.use('/api/', apiLimiter);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/projects', projectRoutes);
app.use('/api/v1/packages', packageRoutes);
app.use('/api/v1/audit-categories', categoryRoutes);
app.use('/api/v1/audits', auditRoutes);
app.use('/api/v1/capa', capaRoutes);
app.use('/api/v1/followups', followupRoutes);
app.use('/api/v1/kpi', kpiRoutes);
app.use('/api/v1/dashboard', dashboardRoutes);
app.use('/api/v1/reports', reportRoutes);
app.use('/api/v1/maturity', maturityRoutes);
app.use('/api/v1/roles', roleRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/scheduled-reports', scheduledReportRoutes);
app.use('/api/v1/activity', activityRoutes);
app.use('/api/v1/errors', errorRoutes);
app.use('/api/v1/audit-programmes', programmeRoutes);
app.use('/api/v1/audit-analytics', analyticsRoutes);
app.use('/api/v1/sections', sectionRoutes);

// Error handling
app.use(errorHandler);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

// Start server
const startServer = async () => {
  try {
    // Fail fast if JWT_SECRET is missing in production
    getJwtSecret();

    // Test database connection
    await db.query('SELECT NOW()');
    logger.info('Database connected successfully');

    app.listen(PORT, () => {
      logger.info(`Server running on port ${PORT}`);
      logger.info(`Environment: ${process.env.NODE_ENV}`);

      // Start background jobs
      startCapaReminderJob();
      startReportSchedulerJob();
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

export default app;
