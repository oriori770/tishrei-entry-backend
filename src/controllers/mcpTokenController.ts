import { Request, Response } from 'express';
import mongoose from 'mongoose';
import {
  ALL_MCP_SCOPES,
  McpTokenModel,
  generateMcpToken,
  getAllowedScopesForRole,
} from '../models/McpToken';
import {
  ApiResponse,
  CreateMcpTokenRequest,
  CreateMcpTokenResponse,
  McpScope,
  McpTokenInfo,
  UserRole,
} from '../types';

interface AuthRequest extends Request {
  user?: any;
}

const buildMcpPublicUrl = (req: Request): string => {
  if (process.env.MCP_PUBLIC_URL) {
    return process.env.MCP_PUBLIC_URL.replace(/\/$/, '');
  }
  const host = req.get('host') || `localhost:${process.env.PORT || 3001}`;
  return `${req.protocol}://${host}/mcp`;
};

const toTokenInfo = (doc: any): McpTokenInfo => ({
  _id: doc._id.toString(),
  userId: typeof doc.userId === 'object' && doc.userId?._id
    ? doc.userId._id.toString()
    : doc.userId.toString(),
  name: doc.name,
  tokenPrefix: doc.tokenPrefix,
  scopes: doc.scopes,
  expiresAt: doc.expiresAt ?? null,
  revokedAt: doc.revokedAt ?? null,
  lastUsedAt: doc.lastUsedAt ?? null,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

export const createMcpToken = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    const { name, scopes, expiresInDays } = (req.body || {}) as CreateMcpTokenRequest;

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({
        success: false,
        error: 'יש להזין שם לטוקן',
      });
      return;
    }

    if (name.trim().length > 100) {
      res.status(400).json({
        success: false,
        error: 'שם הטוקן לא יכול לעלות על 100 תווים',
      });
      return;
    }

    const requestedScopes: McpScope[] =
      Array.isArray(scopes) && scopes.length > 0 ? Array.from(new Set(scopes)) : ['read'];

    const invalidScopes = requestedScopes.filter((s) => !ALL_MCP_SCOPES.includes(s));
    if (invalidScopes.length > 0) {
      res.status(400).json({
        success: false,
        error: 'נבחרו הרשאות לא תקינות עבור הטוקן',
      });
      return;
    }

    const allowedScopes = getAllowedScopesForRole(user.role as UserRole);
    const forbiddenScopes = requestedScopes.filter((s) => !allowedScopes.includes(s));
    if (forbiddenScopes.length > 0) {
      res.status(403).json({
        success: false,
        error: 'אין לך הרשאה ליצור טוקן עם ההרשאות המבוקשות',
      });
      return;
    }

    let expiresAt: Date | null = null;
    if (expiresInDays !== undefined && expiresInDays !== null) {
      if (
        typeof expiresInDays !== 'number' ||
        !Number.isFinite(expiresInDays) ||
        expiresInDays <= 0 ||
        expiresInDays > 3650
      ) {
        res.status(400).json({
          success: false,
          error: 'תוקף הטוקן בימים חייב להיות מספר חיובי (או ריק עבור טוקן ללא תפוגה)',
        });
        return;
      }
      expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
    }

    const { rawToken, tokenHash, tokenPrefix } = generateMcpToken();

    const created = await McpTokenModel.create({
      userId: user._id,
      name: name.trim(),
      tokenHash,
      tokenPrefix,
      scopes: requestedScopes,
      expiresAt,
    });

    const mcpUrl = buildMcpPublicUrl(req);
    const responseData: CreateMcpTokenResponse = {
      token: rawToken,
      tokenInfo: toTokenInfo(created),
      mcpConfig: {
        mcpServers: {
          'tishrei-entry': {
            url: mcpUrl,
            headers: {
              Authorization: `Bearer ${rawToken}`,
            },
          },
        },
      },
    };

    const response: ApiResponse<CreateMcpTokenResponse> = {
      success: true,
      data: responseData,
      message: 'טוקן MCP נוצר בהצלחה. יש לשמור אותו כעת – לא ניתן יהיה לצפות בו שוב',
    };

    res.status(201).json(response);
  } catch (error) {
    console.error('Create MCP token error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת',
    });
  }
};

export const listMcpTokens = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    const includeAll =
      req.query.all === 'true' &&
      (user.role === UserRole.Admin || user.role === UserRole.SuperAdmin);
    const includeRevoked = req.query.includeRevoked === 'true';

    const query: Record<string, any> = {};
    if (!includeAll) {
      query.userId = user._id;
    }
    if (!includeRevoked) {
      query.revokedAt = null;
    }

    const tokensQuery = McpTokenModel.find(query).sort({ createdAt: -1 });
    if (includeAll) {
      tokensQuery.populate('userId', 'username name role isActive');
    }

    const tokens = await tokensQuery;

    res.status(200).json({
      success: true,
      data: tokens,
    });
  } catch (error) {
    console.error('List MCP tokens error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת',
    });
  }
};

export const revokeMcpToken = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        error: 'מזהה טוקן לא תקין',
      });
      return;
    }

    const tokenDoc = await McpTokenModel.findById(id);
    if (!tokenDoc) {
      res.status(404).json({
        success: false,
        error: 'טוקן לא נמצא',
      });
      return;
    }

    const isOwner = tokenDoc.userId.toString() === user._id.toString();
    const isAdmin = user.role === UserRole.Admin || user.role === UserRole.SuperAdmin;

    if (!isOwner && !isAdmin) {
      res.status(403).json({
        success: false,
        error: 'אין לך הרשאה לבטל טוקן זה',
      });
      return;
    }

    if (!tokenDoc.revokedAt) {
      tokenDoc.revokedAt = new Date();
      await tokenDoc.save();
    }

    res.status(200).json({
      success: true,
      data: toTokenInfo(tokenDoc),
      message: 'טוקן MCP בוטל בהצלחה',
    });
  } catch (error) {
    console.error('Revoke MCP token error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בשרת',
    });
  }
};
