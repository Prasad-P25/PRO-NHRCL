import { Router } from 'express';
import { FollowupController } from '../controllers/followup.controller';
import { authenticate, authorize } from '../middleware/auth';
import { uploadLimiter } from '../middleware/rateLimiter';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';

const router = Router();
const followupController = new FollowupController();

// Staff roles allowed to run follow-up rounds.
export const followupRoles = ['Super Admin', 'PMC Head', 'Package Manager', 'Auditor'] as const;

// Verification photo uploads (same disk scheme as audit/CAPA evidence).
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, process.env.UPLOAD_DIR || './uploads'),
  filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname)),
});
const upload = multer({
  storage,
  limits: { fileSize: parseInt(process.env.MAX_FILE_SIZE || '10485760') },
  fileFilter: (req, file, cb) => {
    const allowed = /jpeg|jpg|png|gif|pdf/;
    if (allowed.test(path.extname(file.originalname).toLowerCase()) && allowed.test(file.mimetype)) return cb(null, true);
    cb(new Error('Invalid file type'));
  },
});

router.use(authenticate);

// Round detail (any authenticated project member can view).
router.get('/:roundId', followupController.getRound);

// Recording outcomes / photos / completing a round — staff only.
router.post('/:roundId/corrections/:capaId', authorize(...followupRoles), followupController.recordOutcome);
router.post(
  '/:roundId/corrections/:capaId/photo',
  authorize(...followupRoles),
  uploadLimiter,
  upload.single('file'),
  followupController.uploadFollowupPhoto
);
router.post('/:roundId/complete', authorize(...followupRoles), followupController.completeRound);

export default router;
