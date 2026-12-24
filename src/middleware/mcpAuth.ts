import { Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { MCP_TOKEN_PREFIX, McpTokenModel, hashMcpToken } from '../models/McpToken';
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAuthTokenModel,
  hashOAuthValue,
} from '../models/OAuth';
import { UserModel } from '../models/User';
import { McpAuthContext, McpScope } from '../types';
import { getOAuthIssuerUrl } from '../utils/mcpUrl';

export interface McpAuthenticatedRequest extends Request {
  mcpAuth?: McpAuthContext;
}

const sendUnauthorized = (req: Request, res: Response, message: string): void => {
  const issuer = getOAuthIssuerUrl(req);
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
  scopes: McpScope[]
): Promise<boolean> => {
  const user = await UserModel.findById(userId).select('-password');
  if (!user || !user.isActive) {
    sendUnauthorized(req, res, 'משתמש לא נמצא או לא פעיל');
    return false;
  }

  const userObj = user.toObject() as any;
  delete userObj.password;

  req.mcpAuth = {
    user: {
      ...userObj,
      _id: user._id.toString(),
    },
    tokenId,
    scopes,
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

    // 1. Personal Access Token (PAT) flow: teb_mcp_...
    if (rawToken.startsWith(MCP_TOKEN_PREFIX)) {
      const tokenHash = hashMcpToken(rawToken);
      const tokenDoc = await McpTokenModel.findOne({ tokenHash });

      if (!tokenDoc) {
        sendUnauthorized(req, res, 'טוקן MCP לא תקין');
        return;
      }

      if (tokenDoc.revokedAt) {
        sendUnauthorized(req, res, 'טוקן MCP בוטל');
        return;
      }

      if (tokenDoc.expiresAt && tokenDoc.expiresAt.getTime() <= Date.now()) {
        sendUnauthorized(req, res, 'טוקן MCP פג תוקף');
        return;
      }

      const now = new Date();
      const shouldUpdateLastUsed =
        !tokenDoc.lastUsedAt || now.getTime() - tokenDoc.lastUsedAt.getTime() > 60_000;

      if (shouldUpdateLastUsed) {
        await McpTokenModel.updateOne(
          { _id: tokenDoc._id },
          { $set: { lastUsedAt: now } }
        );
      }

      const ok = await resolveAuthenticatedUser(
        req,
        res,
        tokenDoc.userId,
        tokenDoc._id.toString(),
        tokenDoc.scopes
      );
      if (ok) next();
      return;
    }

    // 2. OAuth 2.1 Access Token flow (Gemini, Claude.ai, ChatGPT, etc.): teb_oa_...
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

      if (oauthTokenDoc.accessExpiresAt.getTime() <= Date.now()) {
        sendUnauthorized(req, res, 'טוקן OAuth פג תוקף');
        return;
      }

      const now = new Date();
      const shouldUpdateLastUsed =
        !oauthTokenDoc.lastUsedAt ||
        now.getTime() - oauthTokenDoc.lastUsedAt.getTime() > 60_000;

      if (shouldUpdateLastUsed) {
        await OAuthTokenModel.updateOne(
          { _id: oauthTokenDoc._id },
          { $set: { lastUsedAt: now } }
        );
      }

      const ok = await resolveAuthenticatedUser(
        req,
        res,
        oauthTokenDoc.userId,
        `oauth:${oauthTokenDoc._id.toString()}`,
        oauthTokenDoc.scopes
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
