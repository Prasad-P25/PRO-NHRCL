import { Router } from 'express';
import { ProgrammeController } from '../controllers/programme.controller';
import { authenticate, authorize } from '../middleware/auth';

const router = Router();
const controller = new ProgrammeController();

router.use(authenticate);

// Audit programme / annual schedule — managed by Super Admin & PMC Head.
router.get('/', authorize('Super Admin', 'PMC Head'), controller.getAll);
router.post('/', authorize('Super Admin', 'PMC Head'), controller.create);
router.put('/:id', authorize('Super Admin', 'PMC Head'), controller.update);
router.delete('/:id', authorize('Super Admin', 'PMC Head'), controller.remove);

export default router;
