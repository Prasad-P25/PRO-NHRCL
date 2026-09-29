import { Router } from 'express';
import { SectionController } from '../controllers/section.controller';
import { authenticate, authorize } from '../middleware/auth';

const router = Router();
const controller = new SectionController();

router.use(authenticate);

// Project sections (grouping level). List = any project member; manage = Super Admin / PMC Head.
router.get('/', controller.getAll);
router.post('/', authorize('Super Admin', 'PMC Head'), controller.create);
router.put('/:id', authorize('Super Admin', 'PMC Head'), controller.update);
router.delete('/:id', authorize('Super Admin', 'PMC Head'), controller.remove);

export default router;
