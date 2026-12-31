import { Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAuthTokenModel,
  getAllowedScopesForRole,
  hashOAuthValue,
} from '../models/OAuth';
import { UserModel } from '../models/User';
import { TenantModel } from '../models/Tenant';
import { McpAuthContext, McpScope, UserRole } from '../types';
import {
  getMcpResourceUrl,
  getOAuthIssuerUrl,
  normalizeResourceUrl,
  sanitizeHeaderParam,
} from '../utils/mcpUrl';

export interface McpAuthenticatedRequest extends Request {
  mcpAuth?: McpAuthContext;
}

const sendUnauthorized = (req: Request, res: Response, message: string): void => {
  const issuer = sanitizeHeaderParam(getOAuthIssuerUrl(req));
  res.setHeader(
    'WWW-Authenticate',
    `Bearer realm="tishrei-entry-mcp", resource_metadata="${issuer}/.well-known/oauth-protected-resource"`
  );
  res.status(401).json({
    jsonrpc: '2.0',
    error: {
      code: -32001,
      message,
    },
    id: null,
  });
};

const resolveAuthenticatedUser = async (
  req: McpAuthenticatedRequest,
  res: Response,
  userId: any,
  tokenId: string,
  scopes: McpScope[],
  tokenTenantId?: any
): Promise<boolean> => {
  const user = await UserModel.findById(userId).select('-password');
  if (!user || !user.isActive) {
    sendUnauthorized(req, res, 'משתמש לא נמצא או לא פעיל');
    return false;
  }

  const allowedScopes = getAllowedScopesForRole(user.role as UserRole);
  const effectiveScopes = scopes.filter((s) => allowedScopes.includes(s));

  const userObj = user.toObject() as any;
  delete userObj.password;

  const userTenantId = user.tenantId ? user.tenantId.toString() : null;
  const boundTokenTenantId = tokenTenantId ? tokenTenantId.toString() : null;
  let effectiveTenantId: string | null = null;

  if (user.role === UserRole.SuperAdmin) {
    // If SuperAdmin explicitly bound this MCP token to a specific tenant, enforce that tenant lock!
    if (boundTokenTenantId) {
      const tenant = await TenantModel.findById(boundTokenTenantId).select('isActive');
      if (!tenant || !tenant.isActive) {
        sendUnauthorized(req, res, 'הארגון המשויך לחיבור זה אינו פעיל או לא נמצא');
        return false;
      }
      effectiveTenantId = boundTokenTenantId;
    } else if (userTenantId) {
      effectiveTenantId = userTenantId;
    } else {
      effectiveTenantId = null;
    }
  } else {
    if (!userTenantId) {
      sendUnauthorized(req, res, 'המשתמש אינו משויך לארגון');
      return false;
    }
    if (boundTokenTenantId && boundTokenTenantId !== userTenantId) {
      sendUnauthorized(req, res, 'הטוקן משויך לארגון אחר ואינו תקף עוד');
      return false;
    }
    const tenant = await TenantModel.findById(userTenantId).select('isActive');
    if (!tenant || !tenant.isActive) {
      sendUnauthorized(req, res, 'הארגון אינו פעיל או לא נמצא');
      return false;
    }
    effectiveTenantId = userTenantId;
  }

  req.mcpAuth = {
    user: {
      ...userObj,
      _id: user._id.toString(),
    },
    tenantId: effectiveTenantId,
    tokenId,
    scopes: effectiveScopes,
  };
  return true;
};

export const authenticateMcpToken = async (
  req: McpAuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      sendUnauthorized(req, res, 'נדרש טוקן MCP תקין ב-Header מסוג Authorization: Bearer');
      return;
    }

    const rawToken = authHeader.slice('Bearer '.length).trim();
    if (!rawToken) {
      sendUnauthorized(req, res, 'טוקן MCP לא תקין');
      return;
    }

    // OAuth 2.1 Access Token flow (Gemini, Claude.ai, ChatGPT, etc.): teb_oa_...
    if (rawToken.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)) {
      const accessTokenHash = hashOAuthValue(rawToken);
      const oauthTokenDoc = await OAuthTokenModel.findOne({ accessTokenHash });

      if (!oauthTokenDoc) {
        sendUnauthorized(req, res, 'טוקן OAuth לא תקין');
        return;
      }

      if (oauthTokenDoc.revokedAt) {
        sendUnauthorized(req, res, 'טוקן OAuth בוטל');
        return;
      }

      if (
        oauthTokenDoc.accessExpiresAt.getTime() <= Date.now() ||
        (oauthTokenDoc.refreshExpiresAt &&
          oauthTokenDoc.refreshExpiresAt.getTime() <= Date.now())
      ) {
        sendUnauthorized(req, res, 'טוקן OAuth פג תוקף');
        return;
      }

      if (oauthTokenDoc.resource) {
        const expectedResource = normalizeResourceUrl(getMcpResourceUrl(req));
        const tokenResource = normalizeResourceUrl(oauthTokenDoc.resource);
        if (!expectedResource || !tokenResource || tokenResource !== expectedResource) {
          sendUnauthorized(req, res, 'טוקן OAuth אינו מיועד למשאב זה');
          return;
        }
      }

      const now = new Date();
      const shouldUpdateLastUsed =
        !oauthTokenDoc.lastUsedAt ||
        now.getTime() - oauthTokenDoc.lastUsedAt.getTime() > 60_000;

      if (shouldUpdateLastUsed) {
        void OAuthTokenModel.updateOne(
          { _id: oauthTokenDoc._id },
          { $set: { lastUsedAt: now } }
        ).catch((err) => {
          console.error('Failed to update OAuth token lastUsedAt:', err);
        });
      }

      const ok = await resolveAuthenticatedUser(
        req,
        res,
        oauthTokenDoc.userId,
        `oauth:${oauthTokenDoc._id.toString()}`,
        oauthTokenDoc.scopes,
        oauthTokenDoc.tenantId
      );
      if (ok) next();
      return;
    }

    sendUnauthorized(req, res, 'טוקן MCP לא תקין');
  } catch (error) {
    console.error('MCP token authentication error:', error);
    res.status(500).json({
      jsonrpc: '2.0',
      error: {
        code: -32603,
        message: 'שגיאה פנימית באימות טוקן MCP',
      },
      id: null,
    });
  }
};

export const mcpRateLimiter = rateLimit({
  windowMs: Number(process.env.MCP_RATE_LIMIT_WINDOW_MS) || 60 * 1000,
  max: Number(process.env.MCP_RATE_LIMIT_MAX_REQUESTS) || 120,
  keyGenerator: (req: McpAuthenticatedRequest): string => {
    return req.mcpAuth?.tokenId || req.ip || 'anonymous';
  },
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'יותר מדי בקשות MCP, נסה שוב בעוד דקה',
    },
    id: null,
  },
});
