import crypto from 'crypto';
import mongoose, { Schema, Document } from 'mongoose';
import { McpScope, UserRole } from '../types';

export const MCP_TOKEN_PREFIX = 'teb_mcp_';
export const ALL_MCP_SCOPES: McpScope[] = ['read', 'scan', 'write'];

export interface McpTokenDocument extends Document {
  userId: mongoose.Types.ObjectId;
  name: string;
  tokenHash: string;
  tokenPrefix: string;
  scopes: McpScope[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const hashMcpToken = (rawToken: string): string => {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
};

export const generateMcpToken = (): {
  rawToken: string;
  tokenHash: string;
  tokenPrefix: string;
} => {
  const secretPart = crypto.randomBytes(32).toString('hex');
  const rawToken = `${MCP_TOKEN_PREFIX}${secretPart}`;
  const tokenHash = hashMcpToken(rawToken);
  const tokenPrefix = `${rawToken.slice(0, 16)}...`;

  return { rawToken, tokenHash, tokenPrefix };
};

export const getAllowedScopesForRole = (role: UserRole): McpScope[] => {
  if (role === UserRole.SuperAdmin || role === UserRole.Admin) {
    return ['read', 'scan', 'write'];
  }
  return ['read', 'scan'];
};

const mcpTokenSchema = new Schema<McpTokenDocument>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'מזהה משתמש הוא שדה חובה'],
    },
    name: {
      type: String,
      required: [true, 'שם הטוקן הוא שדה חובה'],
      trim: true,
      maxlength: [100, 'שם הטוקן לא יכול לעלות על 100 תווים'],
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      select: false,
    },
    tokenPrefix: {
      type: String,
      required: true,
    },
    scopes: {
      type: [String],
      enum: ALL_MCP_SCOPES,
      default: ['read'],
      required: true,
    },
    expiresAt: {
      type: Date,
      default: null, // null = ללא תאריך תפוגה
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
        delete ret.tokenHash;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform: function (_doc, ret: any) {
        delete ret.tokenHash;
        return ret;
      },
    },
  }
);

mcpTokenSchema.index({ userId: 1, revokedAt: 1 });
mcpTokenSchema.index({ expiresAt: 1 });

export const McpTokenModel = mongoose.model<McpTokenDocument>('McpToken', mcpTokenSchema);
