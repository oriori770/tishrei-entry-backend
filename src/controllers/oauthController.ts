import crypto from 'crypto';
import { Request, Response } from 'express';
import mongoose from 'mongoose';
import {
  ALL_MCP_SCOPES,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_CLIENT_ID_PREFIX,
  OAUTH_CLIENT_SECRET_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAuthAuthCodeModel,
  OAuthAuthRequestModel,
  OAuthClientModel,
  OAuthTokenModel,
  TokenEndpointAuthMethod,
  generateOAuthSecret,
  getAllowedScopesForRole,
  hashOAuthValue,
  timingSafeHashEqual,
  verifyPkceS256,
} from '../models/OAuth';
import { UserModel } from '../models/User';
import { McpScope, UserRole } from '../types';
import { getFrontendUrl, getMcpResourceUrl, getOAuthIssuerUrl } from '../utils/mcpUrl';

interface AuthRequest extends Request {
  user?: any;
}

const AUTH_REQUEST_TTL_MS = 10 * 60 * 1000; // 10 minutes
const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ACCESS_TOKEN_TTL_SECONDS =
  Number(process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS) || 3600; // 1 hour

const isValidRedirectUri = (uri: string): boolean => {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'https:') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

const parseRequestedScopes = (rawScope?: string): McpScope[] => {
  if (!rawScope || typeof rawScope !== 'string') {
    return ['read'];
  }
  const tokens = rawScope
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s): s is McpScope => ALL_MCP_SCOPES.includes(s as McpScope));

  return tokens.length > 0 ? Array.from(new Set(tokens)) : ['read'];
};

const extractClientCredentials = (
  req: Request
): { clientId?: string; clientSecret?: string; authMethod: 'basic' | 'post' | 'none' } => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Basic ')) {
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
      const sepIndex = decoded.indexOf(':');
      if (sepIndex !== -1) {
        const clientId = decodeURIComponent(decoded.slice(0, sepIndex));
        const clientSecret = decodeURIComponent(decoded.slice(sepIndex + 1));
        return { clientId, clientSecret, authMethod: 'basic' };
      }
    } catch {
      return { authMethod: 'none' };
    }
  }

  const clientId =
    typeof req.body?.client_id === 'string' ? req.body.client_id.trim() : undefined;
  const clientSecret =
    typeof req.body?.client_secret === 'string'
      ? req.body.client_secret.trim()
      : undefined;

  return {
    clientId,
    clientSecret,
    authMethod: clientSecret ? 'post' : 'none',
  };
};

const sendOAuthError = (
  res: Response,
  status: number,
  error: string,
  errorDescription: string
): void => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.status(status).json({
    error,
    error_description: errorDescription,
  });
};

// GET /.well-known/oauth-protected-resource (RFC 9728)
export const getProtectedResourceMetadata = (req: Request, res: Response): void => {
  const issuer = getOAuthIssuerUrl(req);
  const resource = getMcpResourceUrl(req);

  res.status(200).json({
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: ALL_MCP_SCOPES,
  });
};

// GET /.well-known/oauth-authorization-server (RFC 8414)
export const getAuthorizationServerMetadata = (req: Request, res: Response): void => {
  const issuer = getOAuthIssuerUrl(req);

  res.status(200).json({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [
      'none',
      'client_secret_post',
      'client_secret_basic',
    ],
    scopes_supported: ALL_MCP_SCOPES,
  });
};

// POST /oauth/register (RFC 7591 Dynamic Client Registration)
export const registerClient = async (req: Request, res: Response): Promise<void> => {
  try {
    const {
      client_name,
      redirect_uris,
      grant_types,
      response_types,
      token_endpoint_auth_method,
    } = req.body || {};

    if (!Array.isArray(redirect_uris) || redirect_uris.length === 0) {
      sendOAuthError(
        res,
        400,
        'invalid_redirect_uri',
        'redirect_uris must be a non-empty array of valid HTTPS or localhost URLs'
      );
      return;
    }

    const validUris = redirect_uris.every(
      (uri: unknown) => typeof uri === 'string' && isValidRedirectUri(uri)
    );
    if (!validUris) {
      sendOAuthError(
        res,
        400,
        'invalid_redirect_uri',
        'All redirect_uris must be valid HTTPS (or localhost HTTP) URLs'
      );
      return;
    }

    const allowedAuthMethods: TokenEndpointAuthMethod[] = [
      'none',
      'client_secret_post',
      'client_secret_basic',
    ];
    const requestedAuthMethod: TokenEndpointAuthMethod =
      typeof token_endpoint_auth_method === 'string' &&
      allowedAuthMethods.includes(token_endpoint_auth_method as TokenEndpointAuthMethod)
        ? (token_endpoint_auth_method as TokenEndpointAuthMethod)
        : 'none';

    const clientId = generateOAuthSecret(OAUTH_CLIENT_ID_PREFIX, 16);
    const issueSecret = requestedAuthMethod !== 'none';
    const rawClientSecret = issueSecret
      ? generateOAuthSecret(OAUTH_CLIENT_SECRET_PREFIX, 32)
      : null;

    const normalizedClientName =
      typeof client_name === 'string' && client_name.trim()
        ? client_name.trim().slice(0, 200)
        : 'MCP Client';

    const normalizedGrantTypes =
      Array.isArray(grant_types) && grant_types.length > 0
        ? grant_types.filter((g: unknown) => typeof g === 'string')
        : ['authorization_code', 'refresh_token'];

    const normalizedResponseTypes =
      Array.isArray(response_types) && response_types.length > 0
        ? response_types.filter((r: unknown) => typeof r === 'string')
        : ['code'];

    await OAuthClientModel.create({
      clientId,
      clientSecretHash: rawClientSecret ? hashOAuthValue(rawClientSecret) : null,
      clientName: normalizedClientName,
      redirectUris: redirect_uris,
      grantTypes: normalizedGrantTypes,
      responseTypes: normalizedResponseTypes,
      tokenEndpointAuthMethod: requestedAuthMethod,
    });

    const issuedAt = Math.floor(Date.now() / 1000);
    const responseBody: Record<string, any> = {
      client_id: clientId,
      client_id_issued_at: issuedAt,
      client_name: normalizedClientName,
      redirect_uris,
      grant_types: normalizedGrantTypes,
      response_types: normalizedResponseTypes,
      token_endpoint_auth_method: requestedAuthMethod,
    };

    if (rawClientSecret) {
      responseBody.client_secret = rawClientSecret;
      responseBody.client_secret_expires_at = 0;
    }

    res.status(201).json(responseBody);
  } catch (error) {
    console.error('OAuth dynamic client registration error:', error);
    sendOAuthError(res, 500, 'server_error', 'שגיאה ברישום לקוח OAuth');
  }
};

// GET /oauth/authorize — validates OAuth request and redirects browser to frontend consent screen
export const authorize = async (req: Request, res: Response): Promise<void> => {
  try {
    const responseType = String(req.query.response_type || '');
    const clientId = String(req.query.client_id || '');
    const redirectUri = String(req.query.redirect_uri || '');
    const codeChallenge = String(req.query.code_challenge || '');
    const codeChallengeMethod = String(req.query.code_challenge_method || '');
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
    const resource = typeof req.query.resource === 'string' ? req.query.resource : undefined;

    // Step 1: Must validate client_id and exact redirect_uri BEFORE any redirect
    if (!clientId || !redirectUri) {
      sendOAuthError(res, 400, 'invalid_request', 'Missing client_id or redirect_uri');
      return;
    }

    const client = await OAuthClientModel.findOne({ clientId });
    if (!client) {
      sendOAuthError(res, 400, 'invalid_client', 'Unknown client_id');
      return;
    }

    if (!client.redirectUris.includes(redirectUri)) {
      sendOAuthError(res, 400, 'invalid_redirect_uri', 'redirect_uri is not registered for this client');
      return;
    }

    const redirectWithError = (errorCode: string, description: string): void => {
      const target = new URL(redirectUri);
      target.searchParams.set('error', errorCode);
      target.searchParams.set('error_description', description);
      if (state) target.searchParams.set('state', state);
      res.redirect(302, target.toString());
    };

    if (responseType !== 'code') {
      redirectWithError('unsupported_response_type', 'Only response_type=code is supported');
      return;
    }

    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      redirectWithError(
        'invalid_request',
        'PKCE with code_challenge and code_challenge_method=S256 is required'
      );
      return;
    }

    const requestedScopes = parseRequestedScopes(scope);
    const requestId = crypto.randomBytes(24).toString('hex');

    await OAuthAuthRequestModel.create({
      requestId,
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      codeChallenge,
      codeChallengeMethod: 'S256',
      state,
      requestedScopes,
      resource,
      expiresAt: new Date(Date.now() + AUTH_REQUEST_TTL_MS),
    });

    const frontendConsentUrl = new URL(`${getFrontendUrl()}/mcp/authorize`);
    frontendConsentUrl.searchParams.set('request_id', requestId);

    res.redirect(302, frontendConsentUrl.toString());
  } catch (error) {
    console.error('OAuth authorize error:', error);
    sendOAuthError(res, 500, 'server_error', 'שגיאה בתהליך ההרשאה');
  }
};

// GET /oauth/authorize/details/:requestId — called by frontend consent page (requires login JWT)
export const getAuthorizeDetails = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    const { requestId } = req.params;
    const authReq = await OAuthAuthRequestModel.findOne({ requestId });

    if (!authReq || authReq.consumedAt || authReq.expiresAt.getTime() <= Date.now()) {
      res.status(400).json({
        success: false,
        error: 'בקשת ההרשאה לא נמצאה, פגה תוקף או כבר טופלה',
      });
      return;
    }

    const allowedScopes = getAllowedScopesForRole(user.role as UserRole);
    const effectiveRequested = authReq.requestedScopes.filter((s) =>
      allowedScopes.includes(s)
    );

    res.status(200).json({
      success: true,
      data: {
        requestId: authReq.requestId,
        clientId: authReq.clientId,
        clientName: authReq.clientName,
        redirectUri: authReq.redirectUri,
        requestedScopes: effectiveRequested.length > 0 ? effectiveRequested : ['read'],
        allowedScopes,
        user: {
          _id: user._id.toString(),
          name: user.name,
          username: user.username,
          role: user.role,
        },
      },
    });
  } catch (error) {
    console.error('OAuth getAuthorizeDetails error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// POST /oauth/authorize/decision — called by frontend when user clicks Approve / Deny
export const submitAuthorizeDecision = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    const { requestId, approved, scopes, expiresInDays } = req.body || {};
    if (!requestId || typeof requestId !== 'string') {
      res.status(400).json({ success: false, error: 'חסר מזהה בקשת הרשאה' });
      return;
    }

    // Validate scopes and expiration before consuming request when approved
    const allowedScopes = getAllowedScopesForRole(user.role as UserRole);
    let finalScopes: McpScope[] = ['read'];
    let tokenExpiresAt: Date | null = null;
    if (approved) {
      if (Array.isArray(scopes) && scopes.length > 0) {
        const uniqueScopes = Array.from(new Set(scopes)) as McpScope[];
        const invalid = uniqueScopes.filter((s) => !ALL_MCP_SCOPES.includes(s));
        if (invalid.length > 0) {
          res.status(400).json({ success: false, error: 'נבחרו הרשאות לא תקינות' });
          return;
        }
        const forbidden = uniqueScopes.filter((s) => !allowedScopes.includes(s));
        if (forbidden.length > 0) {
          res.status(403).json({
            success: false,
            error: 'אין לך הרשאה להעניק את ההרשאות המבוקשות',
          });
          return;
        }
        finalScopes = uniqueScopes;
      }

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
        tokenExpiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
      }
    }

    // Atomically mark request consumed so it can never be replayed
    const authReq = await OAuthAuthRequestModel.findOneAndUpdate(
      {
        requestId,
        consumedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { $set: { consumedAt: new Date() } },
      { new: true }
    );

    if (!authReq) {
      res.status(400).json({
        success: false,
        error: 'בקשת ההרשאה לא נמצאה, פגה תוקף או כבר טופלה',
      });
      return;
    }

    const redirectTarget = new URL(authReq.redirectUri);

    if (!approved) {
      redirectTarget.searchParams.set('error', 'access_denied');
      redirectTarget.searchParams.set('error_description', 'המשתמש דחה את בקשת החיבור');
      if (authReq.state) {
        redirectTarget.searchParams.set('state', authReq.state);
      }

      res.status(200).json({
        success: true,
        data: { redirectUrl: redirectTarget.toString() },
        message: 'בקשת החיבור בוטלה',
      });
      return;
    }

    // If frontend didn't pass explicit scopes, grant intersection of requested & allowed
    if (!Array.isArray(scopes) || scopes.length === 0) {
      const intersection = authReq.requestedScopes.filter((s) =>
        allowedScopes.includes(s)
      );
      finalScopes = intersection.length > 0 ? intersection : ['read'];
    }

    const rawCode = crypto.randomBytes(32).toString('hex');
    await OAuthAuthCodeModel.create({
      codeHash: hashOAuthValue(rawCode),
      clientId: authReq.clientId,
      userId: user._id,
      redirectUri: authReq.redirectUri,
      codeChallenge: authReq.codeChallenge,
      codeChallengeMethod: authReq.codeChallengeMethod,
      scopes: finalScopes,
      resource: authReq.resource,
      tokenExpiresAt,
      expiresAt: new Date(Date.now() + AUTH_CODE_TTL_MS),
    });

    redirectTarget.searchParams.set('code', rawCode);
    if (authReq.state) {
      redirectTarget.searchParams.set('state', authReq.state);
    }

    res.status(200).json({
      success: true,
      data: { redirectUrl: redirectTarget.toString() },
      message: 'החיבור אושר בהצלחה',
    });
  } catch (error) {
    console.error('OAuth submitAuthorizeDecision error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// POST /oauth/token — exchanges authorization_code or refresh_token for access + refresh tokens
export const token = async (req: Request, res: Response): Promise<void> => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');

    const grantType = req.body?.grant_type;
    const { clientId, clientSecret } = extractClientCredentials(req);

    if (!clientId) {
      sendOAuthError(res, 401, 'invalid_client', 'Missing client_id');
      return;
    }

    const client = await OAuthClientModel.findOne({ clientId }).select('+clientSecretHash');
    if (!client) {
      sendOAuthError(res, 401, 'invalid_client', 'Unknown client_id');
      return;
    }

    if (client.clientSecretHash) {
      if (!clientSecret || !timingSafeHashEqual(clientSecret, client.clientSecretHash)) {
        sendOAuthError(res, 401, 'invalid_client', 'Invalid client_secret');
        return;
      }
    }

    if (grantType === 'authorization_code') {
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      const redirectUri =
        typeof req.body?.redirect_uri === 'string' ? req.body.redirect_uri.trim() : '';
      const codeVerifier =
        typeof req.body?.code_verifier === 'string' ? req.body.code_verifier.trim() : '';

      if (!code || !redirectUri || !codeVerifier) {
        sendOAuthError(
          res,
          400,
          'invalid_request',
          'code, redirect_uri, and code_verifier are required'
        );
        return;
      }

      const codeHash = hashOAuthValue(code);
      const authCode = await OAuthAuthCodeModel.findOneAndUpdate(
        { codeHash, usedAt: null },
        { $set: { usedAt: new Date() } },
        { new: true }
      );

      if (!authCode) {
        sendOAuthError(res, 400, 'invalid_grant', 'Invalid or already used authorization code');
        return;
      }

      if (authCode.expiresAt.getTime() <= Date.now()) {
        sendOAuthError(res, 400, 'invalid_grant', 'Authorization code expired');
        return;
      }

      if (authCode.clientId !== client.clientId || authCode.redirectUri !== redirectUri) {
        sendOAuthError(res, 400, 'invalid_grant', 'client_id or redirect_uri mismatch');
        return;
      }

      if (!verifyPkceS256(codeVerifier, authCode.codeChallenge)) {
        sendOAuthError(res, 400, 'invalid_grant', 'Invalid PKCE code_verifier');
        return;
      }

      const user = await UserModel.findById(authCode.userId).select('-password');
      if (!user || !user.isActive) {
        sendOAuthError(res, 400, 'invalid_grant', 'User is not active');
        return;
      }

      const refreshExpiresAt = authCode.tokenExpiresAt ?? null;
      if (refreshExpiresAt && refreshExpiresAt.getTime() <= Date.now()) {
        sendOAuthError(res, 400, 'invalid_grant', 'Token expiration already passed');
        return;
      }

      const nowMs = Date.now();
      const defaultAccessExpMs = nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000;
      const effectiveAccessExpMs = refreshExpiresAt
        ? Math.min(defaultAccessExpMs, refreshExpiresAt.getTime())
        : defaultAccessExpMs;
      const expiresIn = Math.max(1, Math.floor((effectiveAccessExpMs - nowMs) / 1000));

      const rawAccessToken = generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32);
      const rawRefreshToken = generateOAuthSecret(OAUTH_REFRESH_TOKEN_PREFIX, 32);

      await OAuthTokenModel.create({
        userId: user._id,
        clientId: client.clientId,
        clientName: client.clientName,
        accessTokenHash: hashOAuthValue(rawAccessToken),
        refreshTokenHash: hashOAuthValue(rawRefreshToken),
        scopes: authCode.scopes,
        accessExpiresAt: new Date(effectiveAccessExpMs),
        refreshExpiresAt,
      });

      res.status(200).json({
        access_token: rawAccessToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        refresh_token: rawRefreshToken,
        scope: authCode.scopes.join(' '),
      });
      return;
    }

    if (grantType === 'refresh_token') {
      const rawRefreshToken =
        typeof req.body?.refresh_token === 'string' ? req.body.refresh_token.trim() : '';

      if (!rawRefreshToken) {
        sendOAuthError(res, 400, 'invalid_request', 'Missing refresh_token');
        return;
      }

      const refreshTokenHash = hashOAuthValue(rawRefreshToken);
      const tokenDoc = await OAuthTokenModel.findOne({
        refreshTokenHash,
        revokedAt: null,
      }).select('+refreshTokenHash');

      if (!tokenDoc || tokenDoc.clientId !== client.clientId) {
        sendOAuthError(res, 400, 'invalid_grant', 'Invalid or revoked refresh_token');
        return;
      }

      if (tokenDoc.refreshExpiresAt && tokenDoc.refreshExpiresAt.getTime() <= Date.now()) {
        sendOAuthError(res, 400, 'invalid_grant', 'Refresh token expired');
        return;
      }

      const user = await UserModel.findById(tokenDoc.userId).select('-password');
      if (!user || !user.isActive) {
        sendOAuthError(res, 400, 'invalid_grant', 'User is not active');
        return;
      }

      // Issue a fresh access_token while preserving the same refresh_token (expected by Gemini)
      const nowMs = Date.now();
      const defaultAccessExpMs = nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000;
      const effectiveAccessExpMs = tokenDoc.refreshExpiresAt
        ? Math.min(defaultAccessExpMs, tokenDoc.refreshExpiresAt.getTime())
        : defaultAccessExpMs;
      const expiresIn = Math.max(1, Math.floor((effectiveAccessExpMs - nowMs) / 1000));

      const newAccessToken = generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32);
      tokenDoc.accessTokenHash = hashOAuthValue(newAccessToken);
      tokenDoc.accessExpiresAt = new Date(effectiveAccessExpMs);
      await tokenDoc.save();

      res.status(200).json({
        access_token: newAccessToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        refresh_token: rawRefreshToken,
        scope: tokenDoc.scopes.join(' '),
      });
      return;
    }

    sendOAuthError(
      res,
      400,
      'unsupported_grant_type',
      'Supported grant_types are authorization_code and refresh_token'
    );
  } catch (error) {
    console.error('OAuth token error:', error);
    sendOAuthError(res, 500, 'server_error', 'שגיאה בהנפקת טוקן OAuth');
  }
};

// POST /oauth/revoke (RFC 7009)
export const revoke = async (req: Request, res: Response): Promise<void> => {
  try {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (rawToken) {
      const tokenHash = hashOAuthValue(rawToken);
      await OAuthTokenModel.updateMany(
        {
          $or: [{ accessTokenHash: tokenHash }, { refreshTokenHash: tokenHash }],
          revokedAt: null,
        },
        { $set: { revokedAt: new Date() } }
      );
    }
    // RFC 7009: always return 200 OK even if token was invalid or already revoked
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('OAuth revoke error:', error);
    res.status(200).json({ success: true });
  }
};

// GET /oauth/connections — allows logged-in users to see their connected AI apps (Gemini, Claude, etc.)
export const listOAuthConnections = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    const connections = await OAuthTokenModel.find({
      userId: user._id,
      revokedAt: null,
    }).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      data: connections,
    });
  } catch (error) {
    console.error('List OAuth connections error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// DELETE /oauth/connections/:id — allows user or admin to disconnect an OAuth app from the website UI
export const revokeOAuthConnection = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'מזהה חיבור לא תקין' });
      return;
    }

    const connection = await OAuthTokenModel.findById(id);
    if (!connection) {
      res.status(404).json({ success: false, error: 'חיבור לא נמצא' });
      return;
    }

    const isOwner = connection.userId.toString() === user._id.toString();
    const isAdmin = user.role === UserRole.Admin || user.role === UserRole.SuperAdmin;
    if (!isOwner && !isAdmin) {
      res.status(403).json({ success: false, error: 'אין לך הרשאה לנתק חיבור זה' });
      return;
    }

    if (!connection.revokedAt) {
      connection.revokedAt = new Date();
      await connection.save();
    }

    res.status(200).json({
      success: true,
      data: connection,
      message: 'החיבור נותק בהצלחה',
    });
  } catch (error) {
    console.error('Revoke OAuth connection error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};
