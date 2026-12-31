// טיפוסים עבור השרת - מערכת ניהול רישום וכניסות רב-ארגונית (Multi-Tenant)

/** @deprecated השתמש ב-tenant.groupTypes הדינמיים במקום enum קשיח */
export enum GroupType {
  HighSchoolFullMonth = "תיכון תכניות חודש מלא",
  HighSchoolPartialAfterYom = "חודש חלקי (אחרי יוכ\"פ)",
  ApartmentPlusPrograms = "דירה + תכניות",
  SeminarFullMonth = "סמינר - תכניות חודש מלא",
  SeminarAfterYom = "סמינר - תכניות אחרי יוכ\"פ",
  Women = "נשים",
}

export enum UserRole {
  SuperAdmin = "superadmin",
  Admin = "admin",
  Scanner = "scanner"
}

export interface TenantBranding {
  logoText: string;
  logoSubtext?: string;
  logoUrl?: string;
  primaryColor?: string;
  contactEmail?: string;
  contactPhone?: string;
  website?: string;
}

export interface TenantGroupType {
  key: string;
  label: string;
  isActive: boolean;
}

export interface TenantCategory {
  key: string;
  display_name: string;
  description: string;
  icon?: string;
  is_active: boolean;
}

export interface TenantSettings {
  requireParticipantApproval: boolean;
  allowManualEntry: boolean;
}

export type OntologyEntityName = 'Participant' | 'Entry' | 'Event';

export interface EntityTerminology {
  singular: string;
  plural: string;
}

export interface TenantOntology {
  terminology?: Partial<Record<OntologyEntityName, EntityTerminology>>;
  fieldLabels?: Record<string, string>;
  hiddenFields?: string[];
  policies?: string[];
}

export interface Tenant {
  _id?: string;
  slug: string;
  name: string;
  description?: string;
  branding: TenantBranding;
  groupTypes: TenantGroupType[];
  categories: TenantCategory[];
  settings: TenantSettings;
  ontology?: TenantOntology;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface Participant {
  _id?: string;
  tenantId: string;
  name: string;
  family: string;
  barcode: string;
  phone: string;
  email?: string;
  city?: string;
  schoolClass?: string;
  branch?: string;
  groupType: string;
  isApproved: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface User {
  _id?: string;
  tenantId?: string | null;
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
  tenantId: string;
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
  tenantId: string;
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
  tenant?: Tenant | null;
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

export interface McpAuthContext {
  user: Omit<User, 'password'> & { _id: string };
  tenantId: string | null;
  tokenId: string;
  scopes: McpScope[];
}