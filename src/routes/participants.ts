import { Router } from 'express';
import {
  getAllParticipants,
  getParticipantById,
  createParticipant,
  updateParticipant,
  deleteParticipant,
  getParticipantByBarcode
} from '../controllers/participantController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { resolveTenantContext } from '../middleware/tenant';

const router = Router();

// All routes require authentication and active tenant context
router.use(authenticateToken);
router.use(resolveTenantContext);

// Routes accessible by both admin and scanner
router.get('/', getAllParticipants);
router.get('/barcode/:barcode', getParticipantByBarcode);
router.get('/:id', getParticipantById);

// Admin only routes
router.post('/', requireAdmin, createParticipant);
router.put('/:id', requireAdmin, updateParticipant);
router.delete('/:id', requireAdmin, deleteParticipant);

export default router; 