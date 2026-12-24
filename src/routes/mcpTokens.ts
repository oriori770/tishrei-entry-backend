import { Router } from 'express';
import {
  createMcpToken,
  listMcpTokens,
  revokeMcpToken,
} from '../controllers/mcpTokenController';
import { authenticateToken } from '../middleware/auth';

const router = Router();

// All MCP token management endpoints require standard login JWT authentication
router.use(authenticateToken);

router.post('/', createMcpToken);
router.get('/', listMcpTokens);
router.delete('/:id', revokeMcpToken);

export default router;
