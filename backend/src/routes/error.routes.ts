import { Router } from 'express';
import { ErrorController } from '../controllers/error.controller';
import { authenticate, authorize } from '../middleware/auth';

const router = Router();
const errorController = new ErrorController();

// Public: clients report frontend crashes here (best-effort user attribution).
router.post('/client', errorController.recordClientError);

// Super-Admin-only: review recorded errors.
router.get('/', authenticate, authorize('Super Admin'), errorController.getErrors);

export default router;
