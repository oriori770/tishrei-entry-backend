// טיפוסים עבור השרת - מערכת ניהול רישום וכניסות

export enum GroupType {
  HighSchoolFullMonth = "תיכון תכניות חודש מלא",
  HighSchoolPartialAfterYom = "חודש חלקי (אחרי יוכ\"פ)",
  ApartmentPlusPrograms = "דירה + תכניות",
  SeminarFullMonth = "סמינר - תכניות חודש מלא",
  SeminarAfterYom = "סמינר - תכניות אחרי יוכ\"פ",
  Women = "נשים",  // הוספנו כאן
}

export enum UserRole {
  SuperAdmin = "superadmin",
  Admin = "admin",
  Scanner = "scanner"
}

export interface Participant {
  _id?: string;
  name: string;
  family: string;
  barcode: string;
  phone: string;
  email: string;
  city: string;
  schoolClass: string;
  branch: string;
  groupType: GroupType;
  isApproved: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface User {
  _id?: string;
  username: string;
  password: string;
  name: string;
  email?: string;
  role: UserRole;
  isActive: boolean;
  resetPasswordToken?: string;
  resetPasswordExpires?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface Event {
  _id?: string;
  name: string;
  date: Date;
  description?: string;
  isActive: boolean;
  group_id?: string;
  category?: string;
  time_bucket?: string;
  categorySource?: 'manual' | 'ai';
  createdAt?: Date;
  updatedAt?: Date;
}

export interface Entry {
  _id?: string;
  participantId: string;
  eventId: string;
  scannerId: string;
  entryTime: Date;
  method: 'barcode' | 'manual';
  createdAt?: Date;
}

export interface EntryWithDetails extends Entry {
  participant: Participant;
  event: Event;
  scanner: User;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: Omit<User, 'password'>;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  message?: string;
  error?: string;
}

export interface PaginationParams {
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// MCP Types
export type McpScope = 'read' | 'scan' | 'write';

export interface McpTokenInfo {
  _id: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  scopes: McpScope[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface CreateMcpTokenRequest {
  name: string;
  scopes?: McpScope[];
  expiresInDays?: number | null;
}

export interface CreateMcpTokenResponse {
  token: string;
  tokenInfo: McpTokenInfo;
  mcpConfig: {
    mcpServers: {
      'tishrei-entry': {
        url: string;
        headers: {
          Authorization: string;
        };
      };
    };
  };
}

export interface McpAuthContext {
  user: Omit<User, 'password'> & { _id: string };
  tokenId: string;
  scopes: McpScope[];
}