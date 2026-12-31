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
  isValidPkceCodeChallenge,
  isValidPkceCodeVerifier,
  timingSafeHashEqual,
  verifyPkceS256,
} from '../models/OAuth';
import { UserModel } from '../models/User';
import { TenantModel } from '../models/Tenant';
import { McpScope, UserRole } from '../types';
import {
  getFrontendUrl,
  getMcpResourceUrl,
  getOAuthIssuerUrl,
  normalizeResourceUrl,
} from '../utils/mcpUrl';

interface AuthRequest extends Request {
  user?: any;
}

const AUTH_REQUEST_TTL_MS = 10 * 60 * 1000; // 10 minutes
const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const parsedAccessTtl = Number(process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS);
const ACCESS_TOKEN_TTL_SECONDS =
  Number.isFinite(parsedAccessTtl) && parsedAccessTtl >= 60 ? parsedAccessTtl : 3600; // 1 hour

const SUPPORTED_GRANT_TYPES = ['authorization_code', 'refresh_token'];
const SUPPORTED_RESPONSE_TYPES = ['code'];
const ALLOWED_AUTH_METHODS: TokenEndpointAuthMethod[] = [
  'none',
  'client_secret_post',
  'client_secret_basic',
];
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2048;

const getSingleQueryParam = (
  query: Request['query'],
  key: string
): { ok: true; value?: string } | { ok: false } => {
  const raw = query[key];
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== 'string') {
    return { ok: false };
  }
  return { ok: true, value: raw };
};

const getAllowedRedirectHosts = (): string[] => {
  const raw = process.env.OAUTH_ALLOWED_REDIRECT_HOSTS;
  if (!raw) return [];
  return raw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
};

const isValidRedirectUri = (uri: string): boolean => {
  if (!uri || uri.length > MAX_REDIRECT_URI_LENGTH) {
    return false;
  }
  try {
    const parsed = new URL(uri);
    if (parsed.hash !== '' || parsed.username !== '' || parsed.password !== '') {
      return false;
    }
    if (parsed.protocol === 'https:') {
      const allowedHosts = getAllowedRedirectHosts();
      if (allowedHosts.length > 0) {
        return allowedHosts.includes(parsed.hostname.toLowerCase());
      }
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
): {
  clientId?: string;
  clientSecret?: string;
  authMethod: 'basic' | 'post' | 'none' | 'conflict';
} => {
  const authHeader = req.headers.authorization;
  const bodyClientId =
    typeof req.body?.client_id === 'string' ? req.body.client_id.trim() : undefined;
  const bodyClientSecret =
    typeof req.body?.client_secret === 'string'
      ? req.body.client_secret.trim()
      : undefined;

  if (authHeader?.startsWith('Basic ')) {
    if (bodyClientSecret) {
      return { authMethod: 'conflict' };
    }
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
      const sepIndex = decoded.indexOf(':');
      if (sepIndex !== -1) {
        const clientId = decodeURIComponent(decoded.slice(0, sepIndex));
        const clientSecret = decodeURIComponent(decoded.slice(sepIndex + 1));
        if (bodyClientId && bodyClientId !== clientId) {
          return { authMethod: 'conflict' };
        }
        return { clientId, clientSecret, authMethod: 'basic' };
      }
      return { authMethod: 'conflict' };
    } catch {
      return { authMethod: 'conflict' };
    }
  }

  return {
    clientId: bodyClientId,
    clientSecret: bodyClientSecret,
    authMethod: bodyClientSecret ? 'post' : 'none',
  };
};

const verifyClientAuth = (
  client: { clientSecretHash: string | null; tokenEndpointAuthMethod: TokenEndpointAuthMethod },
  credentials: { clientSecret?: string; authMethod: 'basic' | 'post' | 'none' | 'conflict' }
): { ok: true } | { ok: false; description: string } => {
  if (credentials.authMethod === 'conflict') {
    return { ok: false, description: 'Conflicting client authentication methods' };
  }

  if (client.tokenEndpointAuthMethod === 'none') {
    if (credentials.authMethod !== 'none' || credentials.clientSecret) {
      return { ok: false, description: 'Public client must not send client_secret' };
    }
    return { ok: true };
  }

  const expectedMethod =
    client.tokenEndpointAuthMethod === 'client_secret_basic' ? 'basic' : 'post';

  if (credentials.authMethod !== expectedMethod) {
    return {
      ok: false,
      description: `Client must authenticate using ${client.tokenEndpointAuthMethod}`,
    };
  }

  if (
    !client.clientSecretHash ||
    !credentials.clientSecret ||
    !timingSafeHashEqual(credentials.clientSecret, client.clientSecretHash)
  ) {
    return { ok: false, description: 'Invalid client_secret' };
  }

  return { ok: true };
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

    if (redirect_uris.length > MAX_REDIRECT_URIS) {
      sendOAuthError(
        res,
        400,
        'invalid_redirect_uri',
        `redirect_uris cannot contain more than ${MAX_REDIRECT_URIS} entries`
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
        'All redirect_uris must be valid HTTPS (or localhost HTTP) URLs without fragments or credentials'
      );
      return;
    }

    let requestedAuthMethod: TokenEndpointAuthMethod = 'none';
    if (token_endpoint_auth_method !== undefined) {
      if (
        typeof token_endpoint_auth_method !== 'string' ||
        !ALLOWED_AUTH_METHODS.includes(token_endpoint_auth_method as TokenEndpointAuthMethod)
      ) {
        sendOAuthError(
          res,
          400,
          'invalid_client_metadata',
          'Unsupported token_endpoint_auth_method'
        );
        return;
      }
      requestedAuthMethod = token_endpoint_auth_method as TokenEndpointAuthMethod;
    }

    let normalizedGrantTypes: string[] = [...SUPPORTED_GRANT_TYPES];
    if (grant_types !== undefined) {
      if (
        !Array.isArray(grant_types) ||
        grant_types.length === 0 ||
        !grant_types.every(
          (g: unknown) => typeof g === 'string' && SUPPORTED_GRANT_TYPES.includes(g)
        )
      ) {
        sendOAuthError(
          res,
          400,
          'invalid_client_metadata',
          'grant_types must be a non-empty subset of supported grant types'
        );
        return;
      }
      normalizedGrantTypes = Array.from(new Set(grant_types));
    }

    let normalizedResponseTypes: string[] = [...SUPPORTED_RESPONSE_TYPES];
    if (response_types !== undefined) {
      if (
        !Array.isArray(response_types) ||
        response_types.length === 0 ||
        !response_types.every(
          (r: unknown) => typeof r === 'string' && SUPPORTED_RESPONSE_TYPES.includes(r)
        )
      ) {
        sendOAuthError(
          res,
          400,
          'invalid_client_metadata',
          'response_types must be a non-empty subset of supported response types'
        );
        return;
      }
      normalizedResponseTypes = Array.from(new Set(response_types));
    }

    const clientId = generateOAuthSecret(OAUTH_CLIENT_ID_PREFIX, 16);
    const issueSecret = requestedAuthMethod !== 'none';
    const rawClientSecret = issueSecret
      ? generateOAuthSecret(OAUTH_CLIENT_SECRET_PREFIX, 32)
      : null;

    const normalizedClientName =
      typeof client_name === 'string' && client_name.trim()
        ? client_name.trim().slice(0, 200)
        : 'MCP Client';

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
    sendOAuthError(res, 500, 'server_error', 'Failed to register OAuth client');
  }
};

// GET /oauth/authorize — validates OAuth request and redirects browser to frontend consent screen
export const authorize = async (req: Request, res: Response): Promise<void> => {
  try {
    const responseTypeParam = getSingleQueryParam(req.query, 'response_type');
    const clientIdParam = getSingleQueryParam(req.query, 'client_id');
    const redirectUriParam = getSingleQueryParam(req.query, 'redirect_uri');
    const codeChallengeParam = getSingleQueryParam(req.query, 'code_challenge');
    const codeChallengeMethodParam = getSingleQueryParam(req.query, 'code_challenge_method');
    const stateParam = getSingleQueryParam(req.query, 'state');
    const scopeParam = getSingleQueryParam(req.query, 'scope');
    const resourceParam = getSingleQueryParam(req.query, 'resource');

    if (
      !responseTypeParam.ok ||
      !clientIdParam.ok ||
      !redirectUriParam.ok ||
      !codeChallengeParam.ok ||
      !codeChallengeMethodParam.ok ||
      !stateParam.ok ||
      !scopeParam.ok ||
      !resourceParam.ok
    ) {
      sendOAuthError(
        res,
        400,
        'invalid_request',
        'Duplicate or malformed query parameter'
      );
      return;
    }

    const responseType = responseTypeParam.value || '';
    const clientId = clientIdParam.value || '';
    const redirectUri = redirectUriParam.value || '';
    const codeChallenge = codeChallengeParam.value || '';
    const codeChallengeMethod = codeChallengeMethodParam.value || '';
    const state = stateParam.value;
    const scope = scopeParam.value;
    const resource = resourceParam.value;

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

    if (
      !codeChallenge ||
      codeChallengeMethod !== 'S256' ||
      !isValidPkceCodeChallenge(codeChallenge)
    ) {
      redirectWithError(
        'invalid_request',
        'PKCE with a valid S256 code_challenge is required'
      );
      return;
    }

    let normalizedResource: string | undefined;
    if (resource !== undefined && resource !== '') {
      const requested = normalizeResourceUrl(resource);
      const expected = normalizeResourceUrl(getMcpResourceUrl(req));
      if (!requested || !expected || requested !== expected) {
        redirectWithError('invalid_target', 'Invalid resource indicator');
        return;
      }
      normalizedResource = requested;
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
      resource: normalizedResource,
      expiresAt: new Date(Date.now() + AUTH_REQUEST_TTL_MS),
    });

    const frontendConsentUrl = new URL(`${getFrontendUrl()}/mcp/authorize`);
    frontendConsentUrl.searchParams.set('request_id', requestId);

    res.redirect(302, frontendConsentUrl.toString());
  } catch (error) {
    console.error('OAuth authorize error:', error);
    sendOAuthError(res, 500, 'server_error', 'Failed to start authorization flow');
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

    // Resolve tenant info & enforce active tenant for non-SuperAdmin users
    let tenantSummary: { _id: string; name: string; slug: string } | null = null;
    let availableTenants: Array<{ _id: string; name: string; slug: string }> | undefined;

    if (user.role === UserRole.SuperAdmin) {
      const activeTenants = await TenantModel.find({ isActive: true })
        .select('name slug')
        .sort({ createdAt: 1 })
        .lean();
      availableTenants = activeTenants.map((t: any) => ({
        _id: t._id.toString(),
        name: t.name,
        slug: t.slug,
      }));
      const headerTenantId =
        typeof req.headers['x-tenant-id'] === 'string'
          ? req.headers['x-tenant-id'].trim()
          : '';
      const matched = headerTenantId
        ? availableTenants.find((t) => t._id === headerTenantId || t.slug === headerTenantId)
        : availableTenants[0];
      tenantSummary = matched ?? null;
    } else {
      if (!user.tenantId) {
        res.status(403).json({
          success: false,
          error: 'המשתמש אינו משויך לארגון',
        });
        return;
      }
      const tenant = await TenantModel.findById(user.tenantId)
        .select('name slug isActive')
        .lean();
      if (!tenant || !tenant.isActive) {
        res.status(403).json({
          success: false,
          error: 'הארגון שלך מושבת כרגע ולא ניתן לאשר חיבורי MCP',
        });
        return;
      }
      tenantSummary = {
        _id: tenant._id.toString(),
        name: tenant.name,
        slug: tenant.slug,
      };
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
        tenant: tenantSummary,
        ...(availableTenants !== undefined ? { availableTenants } : {}),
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

    const { requestId, approved, scopes, expiresInDays, tenantId: requestedTenantId } = req.body || {};
    if (!requestId || typeof requestId !== 'string') {
      res.status(400).json({ success: false, error: 'חסר מזהה בקשת הרשאה' });
      return;
    }

    // Validate tenant binding, scopes, and expiration before consuming request when approved
    const allowedScopes = getAllowedScopesForRole(user.role as UserRole);
    let finalScopes: McpScope[] = ['read'];
    let tokenExpiresAt: Date | null = null;
    let boundTenantId: mongoose.Types.ObjectId | null = null;

    if (approved) {
      if (user.role === UserRole.SuperAdmin) {
        if (requestedTenantId !== undefined && requestedTenantId !== null && requestedTenantId !== '') {
          if (typeof requestedTenantId !== 'string' || !mongoose.Types.ObjectId.isValid(requestedTenantId)) {
            res.status(400).json({ success: false, error: 'מזהה ארגון לא תקין' });
            return;
          }
          const targetTenant = await TenantModel.findById(requestedTenantId).select('isActive');
          if (!targetTenant || !targetTenant.isActive) {
            res.status(400).json({ success: false, error: 'הארגון שנבחר לא נמצא או אינו פעיל' });
            return;
          }
          boundTenantId = targetTenant._id as mongoose.Types.ObjectId;
        } else {
          boundTenantId = null;
        }
      } else {
        // Non-SuperAdmin MUST always bind to their own active tenant (ignore requestedTenantId)
        if (!user.tenantId) {
          res.status(403).json({
            success: false,
            error: 'המשתמש אינו משויך לארגון',
          });
          return;
        }
        const userTenant = await TenantModel.findById(user.tenantId).select('isActive');
        if (!userTenant || !userTenant.isActive) {
          res.status(403).json({
            success: false,
            error: 'הארגון שלך מושבת כרגע ולא ניתן לאשר חיבורי MCP',
          });
          return;
        }
        boundTenantId = userTenant._id as mongoose.Types.ObjectId;
      }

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
          !Number.isInteger(expiresInDays) ||
          expiresInDays < 1 ||
          expiresInDays > 3650
        ) {
          res.status(400).json({
            success: false,
            error: 'תוקף הטוקן בימים חייב להיות מספר שלם חיובי (1-3650, או ריק עבור טוקן ללא תפוגה)',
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
      { returnDocument: 'after' }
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
      redirectTarget.searchParams.set('error_description', 'The user denied the authorization request');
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
      tenantId: boundTenantId,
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
    const credentials = extractClientCredentials(req);

    if (credentials.authMethod === 'conflict') {
      sendOAuthError(
        res,
        401,
        'invalid_client',
        'Conflicting client authentication methods'
      );
      return;
    }

    if (!credentials.clientId) {
      sendOAuthError(res, 401, 'invalid_client', 'Missing client_id');
      return;
    }

    const client = await OAuthClientModel.findOne({
      clientId: credentials.clientId,
    }).select('+clientSecretHash');
    if (!client) {
      sendOAuthError(res, 401, 'invalid_client', 'Unknown client_id');
      return;
    }

    const authCheck = verifyClientAuth(client, credentials);
    if (!authCheck.ok) {
      sendOAuthError(res, 401, 'invalid_client', authCheck.description);
      return;
    }

    if (typeof grantType !== 'string' || !SUPPORTED_GRANT_TYPES.includes(grantType)) {
      sendOAuthError(
        res,
        400,
        'unsupported_grant_type',
        'Supported grant_types are authorization_code and refresh_token'
      );
      return;
    }

    if (!client.grantTypes.includes(grantType)) {
      sendOAuthError(
        res,
        400,
        'unauthorized_client',
        'Client is not authorized to use this grant_type'
      );
      return;
    }

    if (grantType === 'authorization_code') {
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      const redirectUri =
        typeof req.body?.redirect_uri === 'string' ? req.body.redirect_uri.trim() : '';
      const codeVerifier =
        typeof req.body?.code_verifier === 'string' ? req.body.code_verifier.trim() : '';
      const requestedResourceRaw =
        typeof req.body?.resource === 'string' ? req.body.resource.trim() : '';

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
        // RFC 6749 §4.1.2: if an already-used code is replayed, revoke all tokens issued from it
        const replayedCode = await OAuthAuthCodeModel.findOne({ codeHash });
        if (replayedCode) {
          await OAuthTokenModel.updateMany(
            { authCodeId: replayedCode._id, revokedAt: null },
            { $set: { revokedAt: new Date() } }
          );
        }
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

      if (
        !isValidPkceCodeVerifier(codeVerifier) ||
        !verifyPkceS256(codeVerifier, authCode.codeChallenge)
      ) {
        sendOAuthError(res, 400, 'invalid_grant', 'Invalid PKCE code_verifier');
        return;
      }

      if (requestedResourceRaw) {
        const normalizedReqResource = normalizeResourceUrl(requestedResourceRaw);
        const normalizedExpected = normalizeResourceUrl(getMcpResourceUrl(req));
        if (
          !normalizedReqResource ||
          !normalizedExpected ||
          normalizedReqResource !== normalizedExpected ||
          (authCode.resource && normalizedReqResource !== authCode.resource)
        ) {
          sendOAuthError(res, 400, 'invalid_target', 'Invalid resource indicator');
          return;
        }
      }

      const user = await UserModel.findById(authCode.userId).select('-password');
      if (!user || !user.isActive) {
        sendOAuthError(res, 400, 'invalid_grant', 'User is not active');
        return;
      }

      // Verify tenant binding & active tenant status
      let tokenTenantId: mongoose.Types.ObjectId | null = null;
      if (user.role === UserRole.SuperAdmin) {
        if (authCode.tenantId) {
          const boundTenant = await TenantModel.findById(authCode.tenantId).select('isActive');
          if (!boundTenant || !boundTenant.isActive) {
            sendOAuthError(res, 400, 'invalid_grant', 'Organization is not active');
            return;
          }
          tokenTenantId = boundTenant._id as mongoose.Types.ObjectId;
        }
      } else {
        if (!user.tenantId) {
          sendOAuthError(res, 400, 'invalid_grant', 'User is not assigned to an organization');
          return;
        }
        if (authCode.tenantId && authCode.tenantId.toString() !== user.tenantId.toString()) {
          sendOAuthError(res, 400, 'invalid_grant', 'Organization binding mismatch');
          return;
        }
        const userTenant = await TenantModel.findById(user.tenantId).select('isActive');
        if (!userTenant || !userTenant.isActive) {
          sendOAuthError(res, 400, 'invalid_grant', 'Organization is not active');
          return;
        }
        tokenTenantId = userTenant._id as mongoose.Types.ObjectId;
      }

      const allowedScopes = getAllowedScopesForRole(user.role as UserRole);
      const effectiveScopes = authCode.scopes.filter((s) => allowedScopes.includes(s));
      if (effectiveScopes.length === 0) {
        sendOAuthError(res, 400, 'invalid_grant', 'User no longer has permitted scopes');
        return;
      }

      const refreshExpiresAt = authCode.tokenExpiresAt ?? null;
      const nowMs = Date.now();
      if (refreshExpiresAt && refreshExpiresAt.getTime() <= nowMs) {
        sendOAuthError(res, 400, 'invalid_grant', 'Token expiration already passed');
        return;
      }

      const defaultAccessExpMs = nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000;
      const effectiveAccessExpMs = refreshExpiresAt
        ? Math.min(defaultAccessExpMs, refreshExpiresAt.getTime())
        : defaultAccessExpMs;
      const expiresIn = Math.max(1, Math.floor((effectiveAccessExpMs - nowMs) / 1000));

      const rawAccessToken = generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32);
      const rawRefreshToken = generateOAuthSecret(OAUTH_REFRESH_TOKEN_PREFIX, 32);

      await OAuthTokenModel.create({
        userId: user._id,
        tenantId: tokenTenantId,
        clientId: client.clientId,
        clientName: client.clientName,
        authCodeId: authCode._id,
        resource: authCode.resource,
        accessTokenHash: hashOAuthValue(rawAccessToken),
        refreshTokenHash: hashOAuthValue(rawRefreshToken),
        scopes: effectiveScopes,
        accessExpiresAt: new Date(effectiveAccessExpMs),
        refreshExpiresAt,
      });

      res.status(200).json({
        access_token: rawAccessToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        refresh_token: rawRefreshToken,
        scope: effectiveScopes.join(' '),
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

      // Verify tenant is still active and matches token binding on refresh
      if (user.role === UserRole.SuperAdmin) {
        if (tokenDoc.tenantId) {
          const boundTenant = await TenantModel.findById(tokenDoc.tenantId).select('isActive');
          if (!boundTenant || !boundTenant.isActive) {
            sendOAuthError(res, 400, 'invalid_grant', 'Organization is not active');
            return;
          }
        }
      } else {
        if (!user.tenantId) {
          sendOAuthError(res, 400, 'invalid_grant', 'User is not assigned to an organization');
          return;
        }
        if (tokenDoc.tenantId && tokenDoc.tenantId.toString() !== user.tenantId.toString()) {
          sendOAuthError(res, 400, 'invalid_grant', 'Organization binding mismatch');
          return;
        }
        const userTenant = await TenantModel.findById(user.tenantId).select('isActive');
        if (!userTenant || !userTenant.isActive) {
          sendOAuthError(res, 400, 'invalid_grant', 'Organization is not active');
          return;
        }
      }

      const allowedScopes = getAllowedScopesForRole(user.role as UserRole);
      const effectiveScopes = tokenDoc.scopes.filter((s) => allowedScopes.includes(s));
      if (effectiveScopes.length === 0) {
        sendOAuthError(res, 400, 'invalid_grant', 'User no longer has permitted scopes');
        return;
      }

      // Issue a fresh access_token while preserving the same refresh_token (expected by Gemini)
      const nowMs = Date.now();
      const defaultAccessExpMs = nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000;
      const effectiveAccessExpMs = tokenDoc.refreshExpiresAt
        ? Math.min(defaultAccessExpMs, tokenDoc.refreshExpiresAt.getTime())
        : defaultAccessExpMs;

      if (effectiveAccessExpMs <= nowMs) {
        sendOAuthError(res, 400, 'invalid_grant', 'Refresh token expired');
        return;
      }

      const expiresIn = Math.max(1, Math.floor((effectiveAccessExpMs - nowMs) / 1000));

      const newAccessToken = generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32);
      tokenDoc.accessTokenHash = hashOAuthValue(newAccessToken);
      tokenDoc.accessExpiresAt = new Date(effectiveAccessExpMs);
      tokenDoc.scopes = effectiveScopes;
      await tokenDoc.save();

      res.status(200).json({
        access_token: newAccessToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        refresh_token: rawRefreshToken,
        scope: effectiveScopes.join(' '),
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
    sendOAuthError(res, 500, 'server_error', 'Failed to issue OAuth token');
  }
};

// POST /oauth/revoke (RFC 7009)
export const revoke = async (req: Request, res: Response): Promise<void> => {
  try {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const credentials = extractClientCredentials(req);

    if (credentials.authMethod === 'conflict') {
      sendOAuthError(
        res,
        401,
        'invalid_client',
        'Conflicting client authentication methods'
      );
      return;
    }

    if (rawToken) {
      const tokenHash = hashOAuthValue(rawToken);
      const tokenDoc = await OAuthTokenModel.findOne({
        $or: [{ accessTokenHash: tokenHash }, { refreshTokenHash: tokenHash }],
        revokedAt: null,
      });

      if (tokenDoc) {
        const client = await OAuthClientModel.findOne({
          clientId: tokenDoc.clientId,
        }).select('+clientSecretHash');

        if (client?.clientSecretHash) {
          if (credentials.clientId !== tokenDoc.clientId) {
            sendOAuthError(res, 401, 'invalid_client', 'Client authentication required');
            return;
          }
          const authCheck = verifyClientAuth(client, credentials);
          if (!authCheck.ok) {
            sendOAuthError(res, 401, 'invalid_client', authCheck.description);
            return;
          }
        } else if (credentials.clientId && credentials.clientId !== tokenDoc.clientId) {
          // Public client supplied mismatched client_id: do not revoke another client's token
          res.status(200).json({ success: true });
          return;
        }

        await OAuthTokenModel.updateOne(
          { _id: tokenDoc._id, revokedAt: null },
          { $set: { revokedAt: new Date() } }
        );
      }
    }
    // RFC 7009: return 200 OK even if token was invalid or already revoked
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('OAuth revoke error:', error);
    // RFC 7009 §2.2.1: signal temporary failure instead of falsely claiming revocation succeeded
    sendOAuthError(
      res,
      503,
      'temporarily_unavailable',
      'Unable to process token revocation right now'
    );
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
    })
      .populate('tenantId', 'name slug')
      .sort({ createdAt: -1 });

    const serialized = connections.map((doc: any) => {
      const obj = doc.toObject();
      const populatedTenant = obj.tenantId && typeof obj.tenantId === 'object' && obj.tenantId._id
        ? {
            _id: obj.tenantId._id.toString(),
            name: obj.tenantId.name,
            slug: obj.tenantId.slug,
          }
        : null;
      return {
        ...obj,
        tenantId: populatedTenant ? populatedTenant._id : (obj.tenantId ? obj.tenantId.toString() : null),
        tenant: populatedTenant,
      };
    });

    res.status(200).json({
      success: true,
      data: serialized,
    });
  } catch (error) {
    console.error('List OAuth connections error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// DELETE /oauth/connections/:id — allows user or admin (within same tenant) to disconnect an OAuth app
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

    if (!isOwner && user.role === UserRole.Admin) {
      const owner = await UserModel.findById(connection.userId).select('role tenantId');
      if (owner?.role === UserRole.SuperAdmin) {
        res.status(403).json({
          success: false,
          error: 'אין לך הרשאה לנתק חיבור של מנהל ראשי',
        });
        return;
      }

      const connectionTenantId =
        connection.tenantId?.toString() || owner?.tenantId?.toString() || null;
      const adminTenantId = user.tenantId?.toString() || null;

      if (!adminTenantId || !connectionTenantId || connectionTenantId !== adminTenantId) {
        res.status(403).json({
          success: false,
          error: 'אין לך הרשאה לנתק חיבור של ארגון אחר',
        });
        return;
      }

      if (owner?.role === UserRole.Admin) {
        res.status(403).json({
          success: false,
          error: 'מנהל רגיל אינו רשאי לנתק חיבור של מנהל אחר',
        });
        return;
      }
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
