import { Router } from 'express';
import {
  getCurrentTenant,
  updateCurrentTenant,
  listTenants,
  getTenantById,
  createTenant,
  updateTenant,
  toggleTenantStatus,
} from '../controllers/tenantController';
import {
  authenticateToken,
  requireAdmin,
  requireSuperAdmin,
} from '../middleware/auth';
import { resolveTenantContext } from '../middleware/tenant';

const router = Router();

router.use(authenticateToken);

// Active tenant for logged-in user (or selected tenant for SuperAdmin)
router.get('/current', resolveTenantContext, getCurrentTenant);
router.patch('/current', requireAdmin, resolveTenantContext, updateCurrentTenant);

// SuperAdmin platform management
router.get('/', requireSuperAdmin, listTenants);
router.get('/:id', requireSuperAdmin, getTenantById);
router.post('/', requireSuperAdmin, createTenant);
router.put('/:id', requireSuperAdmin, updateTenant);
router.patch('/:id/toggle-status', requireSuperAdmin, toggleTenantStatus);

export default router;
