import { Router } from 'express';
import rateLimit from 'express-rate-limit';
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

const oauthRegisterLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Number(process.env.OAUTH_REGISTER_RATE_LIMIT_MAX) || 20,
  skip: () => process.env.NODE_ENV === 'test',
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'too_many_requests',
    error_description: 'Too many client registration requests, please try again later',
  },
});

const oauthTokenLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: Number(process.env.OAUTH_TOKEN_RATE_LIMIT_MAX) || 60,
  skip: () => process.env.NODE_ENV === 'test',
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'too_many_requests',
    error_description: 'Too many token requests, please try again later',
  },
});

// Public OAuth 2.1 protocol endpoints (used by Gemini, Claude, ChatGPT, Cursor, etc.)
router.post('/register', oauthRegisterLimiter, registerClient);
router.get('/authorize', authorize);
router.post('/token', oauthTokenLimiter, token);
router.post('/revoke', oauthTokenLimiter, revoke);

// Authenticated website endpoints (used by the frontend consent screen & settings UI)
router.get('/authorize/details/:requestId', authenticateToken, getAuthorizeDetails);
router.post('/authorize/decision', authenticateToken, submitAuthorizeDecision);
router.get('/connections', authenticateToken, listOAuthConnections);
router.delete('/connections/:id', authenticateToken, revokeOAuthConnection);

export default router;
