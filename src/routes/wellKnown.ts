import { Router } from 'express';
import {
  getAuthorizationServerMetadata,
  getProtectedResourceMetadata,
} from '../controllers/oauthController';

const router = Router();

// RFC 9728 Protected Resource Metadata (root and path-suffixed for /mcp)
router.get('/oauth-protected-resource', getProtectedResourceMetadata);
router.get('/oauth-protected-resource/mcp', getProtectedResourceMetadata);

// RFC 8414 Authorization Server Metadata (and OpenID fallback checked by Gemini)
router.get('/oauth-authorization-server', getAuthorizationServerMetadata);
router.get('/openid-configuration', getAuthorizationServerMetadata);

export default router;
