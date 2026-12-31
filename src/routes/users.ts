import { Router } from 'express';
import {
  getAllUsers,
  getUserById,
  createUser,
  updateUser,
  deleteUser,
  toggleUserStatus,
  getScanners,
  resetUserPassword
} from '../controllers/userController';
import { authenticateToken, requireAdmin } from '../middleware/auth';
import { resolveTenantContext } from '../middleware/tenant';

const router = Router();

// All routes require authentication, admin role, and tenant context
router.use(authenticateToken);
router.use(requireAdmin);
router.use(resolveTenantContext);

router.get('/', getAllUsers);
router.get('/scanners', getScanners);
router.get('/:id', getUserById);
router.post('/', createUser);
router.put('/:id', updateUser);
router.delete('/:id', deleteUser);
router.patch('/:id/toggle-status', toggleUserStatus);
router.post('/:id/reset-password', resetUserPassword);

export default router; 