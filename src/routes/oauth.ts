import { Router } from 'express';
import {
  authorize,
  getAuthorizeDetails,
  listOAuthConnections,
  registerClient,
  revoke,
  revokeOAuthConnection,
  submitAuthorizeDecision,
  token,
} from '../controllers/oauthController';
import { authenticateToken } from '../middleware/auth';

const router = Router();

// Public OAuth 2.1 protocol endpoints (used by Gemini, Claude, ChatGPT, Cursor, etc.)
router.post('/register', registerClient);
router.get('/authorize', authorize);
router.post('/token', token);
router.post('/revoke', revoke);

// Authenticated website endpoints (used by the frontend consent screen & settings UI)
router.get('/authorize/details/:requestId', authenticateToken, getAuthorizeDetails);
router.post('/authorize/decision', authenticateToken, submitAuthorizeDecision);
router.get('/connections', authenticateToken, listOAuthConnections);
router.delete('/connections/:id', authenticateToken, revokeOAuthConnection);

export default router;
