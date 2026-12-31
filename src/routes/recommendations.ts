import { Router } from 'express';
import {
  classifyEvent,
  getCategories,
  getEventRecommendations,
  triggerBackfill,
} from '../controllers/recommendationController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { resolveTenantContext } from '../middleware/tenant';

const router = Router();

router.use(authenticateToken);
router.use(resolveTenantContext);

// GET /api/recommendations/categories
router.get('/categories', getCategories);

// POST /api/recommendations/events/:eventId
router.post('/events/:eventId', requireAdmin, getEventRecommendations);

// POST /api/recommendations/events/:eventId/classify
router.post('/events/:eventId/classify', requireAdmin, classifyEvent);

// POST /api/recommendations/backfill
router.post('/backfill', requireAdmin, triggerBackfill);

export default router;
