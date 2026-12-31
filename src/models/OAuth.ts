import crypto from 'crypto';
import mongoose, { Schema, Document } from 'mongoose';
import { McpScope, UserRole } from '../types';

export const ALL_MCP_SCOPES: McpScope[] = ['read', 'scan', 'write'];

export const getAllowedScopesForRole = (role: UserRole): McpScope[] => {
  if (role === UserRole.SuperAdmin || role === UserRole.Admin) {
    return ['read', 'scan', 'write'];
  }
  return ['read', 'scan'];
};

export const OAUTH_CLIENT_ID_PREFIX = 'teb_client_';
export const OAUTH_CLIENT_SECRET_PREFIX = 'teb_secret_';
export const OAUTH_ACCESS_TOKEN_PREFIX = 'teb_oa_';
export const OAUTH_REFRESH_TOKEN_PREFIX = 'teb_or_';

export const hashOAuthValue = (value: string): string => {
  return crypto.createHash('sha256').update(value).digest('hex');
};

export const generateOAuthSecret = (prefix: string, bytes = 32): string => {
  return `${prefix}${crypto.randomBytes(bytes).toString('hex')}`;
};

export const isValidPkceCodeChallenge = (value: string): boolean => {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
};

export const isValidPkceCodeVerifier = (value: string): boolean => {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(value);
};

export const verifyPkceS256 = (codeVerifier: string, codeChallenge: string): boolean => {
  const computed = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  const a = Buffer.from(computed);
  const b = Buffer.from(codeChallenge);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

export const timingSafeHashEqual = (rawValue: string, storedHash: string): boolean => {
  const computed = hashOAuthValue(rawValue);
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(storedHash, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

// 1. Registered OAuth Clients (Dynamic Client Registration RFC 7591)
export type TokenEndpointAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

export interface OAuthClientDocument extends Document {
  clientId: string;
  clientSecretHash: string | null;
  clientName: string;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  createdAt: Date;
  updatedAt: Date;
}

const oauthClientSchema = new Schema<OAuthClientDocument>(
  {
    clientId: {
      type: String,
      required: true,
      unique: true,
    },
    clientSecretHash: {
      type: String,
      default: null,
      select: false,
    },
    clientName: {
      type: String,
      default: 'MCP Client',
      trim: true,
      maxlength: 200,
    },
    redirectUris: {
      type: [String],
      required: true,
    },
    grantTypes: {
      type: [String],
      default: ['authorization_code', 'refresh_token'],
    },
    responseTypes: {
      type: [String],
      default: ['code'],
    },
    tokenEndpointAuthMethod: {
      type: String,
      enum: ['none', 'client_secret_post', 'client_secret_basic'],
      default: 'none',
    },
  },
  { timestamps: true }
);

export const OAuthClientModel = mongoose.model<OAuthClientDocument>(
  'OAuthClient',
  oauthClientSchema
);

// 2. Short-lived Authorization Request (between GET /oauth/authorize and Frontend consent decision)
export interface OAuthAuthRequestDocument extends Document {
  requestId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  state?: string;
  requestedScopes: McpScope[];
  resource?: string;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

const oauthAuthRequestSchema = new Schema<OAuthAuthRequestDocument>(
  {
    requestId: {
      type: String,
      required: true,
      unique: true,
    },
    clientId: {
      type: String,
      required: true,
    },
    clientName: {
      type: String,
      required: true,
    },
    redirectUri: {
      type: String,
      required: true,
    },
    codeChallenge: {
      type: String,
      required: true,
    },
    codeChallengeMethod: {
      type: String,
      enum: ['S256'],
      default: 'S256',
      required: true,
    },
    state: {
      type: String,
    },
    requestedScopes: {
      type: [String],
      enum: ALL_MCP_SCOPES,
      default: ['read'],
    },
    resource: {
      type: String,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

oauthAuthRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthAuthRequestModel = mongoose.model<OAuthAuthRequestDocument>(
  'OAuthAuthRequest',
  oauthAuthRequestSchema
);

// 3. Single-use Authorization Code (exchanged at POST /oauth/token)
export interface OAuthAuthCodeDocument extends Document {
  codeHash: string;
  clientId: string;
  userId: mongoose.Types.ObjectId;
  tenantId?: mongoose.Types.ObjectId | null;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scopes: McpScope[];
  resource?: string;
  tokenExpiresAt: Date | null;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

const oauthAuthCodeSchema = new Schema<OAuthAuthCodeDocument>(
  {
    codeHash: {
      type: String,
      required: true,
      unique: true,
    },
    clientId: {
      type: String,
      required: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      default: null,
    },
    redirectUri: {
      type: String,
      required: true,
    },
    codeChallenge: {
      type: String,
      required: true,
    },
    codeChallengeMethod: {
      type: String,
      enum: ['S256'],
      default: 'S256',
      required: true,
    },
    scopes: {
      type: [String],
      enum: ALL_MCP_SCOPES,
      default: ['read'],
    },
    resource: {
      type: String,
    },
    tokenExpiresAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    usedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

oauthAuthCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthAuthCodeModel = mongoose.model<OAuthAuthCodeDocument>(
  'OAuthAuthCode',
  oauthAuthCodeSchema
);

// 4. Issued OAuth Access + Refresh Tokens (stored hashed only)
export interface OAuthTokenDocument extends Document {
  userId: mongoose.Types.ObjectId;
  tenantId?: mongoose.Types.ObjectId | null;
  clientId: string;
  clientName: string;
  authCodeId?: mongoose.Types.ObjectId | null;
  resource?: string;
  accessTokenHash: string;
  refreshTokenHash: string;
  scopes: McpScope[];
  accessExpiresAt: Date;
  refreshExpiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const oauthTokenSchema = new Schema<OAuthTokenDocument>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      default: null,
    },
    clientId: {
      type: String,
      required: true,
    },
    clientName: {
      type: String,
      default: 'MCP Client',
    },
    authCodeId: {
      type: Schema.Types.ObjectId,
      ref: 'OAuthAuthCode',
      default: null,
    },
    resource: {
      type: String,
    },
    accessTokenHash: {
      type: String,
      required: true,
      unique: true,
      select: false,
    },
    refreshTokenHash: {
      type: String,
      required: true,
      unique: true,
      select: false,
    },
    scopes: {
      type: [String],
      enum: ALL_MCP_SCOPES,
      default: ['read'],
    },
    accessExpiresAt: {
      type: Date,
      required: true,
    },
    refreshExpiresAt: {
      type: Date,
      default: null, // null = ללא תפוגה עד ביטול
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    lastUsedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: function (_doc, ret: any) {
        delete ret.accessTokenHash;
        delete ret.refreshTokenHash;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: function (_doc, ret: any) {
        delete ret.accessTokenHash;
        delete ret.refreshTokenHash;
        return ret;
      },
    },
  }
);

oauthTokenSchema.index({ userId: 1, revokedAt: 1 });
oauthTokenSchema.index({ tenantId: 1, userId: 1, revokedAt: 1 });
oauthTokenSchema.index({ authCodeId: 1 });

export const OAuthTokenModel = mongoose.model<OAuthTokenDocument>(
  'OAuthToken',
  oauthTokenSchema
);
