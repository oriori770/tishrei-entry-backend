import { z } from 'zod';
import {
  EntityTerminology,
  OntologyEntityName,
  TenantCategory,
  TenantGroupType,
} from '../../types';

export const ONTOLOGY_ENTITIES = ['Participant', 'Entry', 'Event'] as const;

export const FILTER_OPERATORS = [
  'eq',
  'neq',
  'in',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
] as const;

export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export type BdtValueType =
  | 'id'
  | 'string'
  | 'date'
  | 'boolean'
  | 'enum'
  | 'fullname';

export interface BdtDefinition {
  bdt: string;
  type: BdtValueType;
  mongoPath: string;
  defaultLabel: string;
  description: string;
  allowedOps: readonly FilterOperator[];
  sortable: boolean;
  groupable: boolean;
  enumValues?: readonly string[];
  /** For Entry aggregation pipeline: whether the filter can run before $lookup */
  stage?: 'preLookup' | 'postLookup';
}

export interface ExposedBdtInfo {
  bdt: string;
  label: string;
  type: BdtValueType;
  description: string;
  allowedOps: FilterOperator[];
  sortable: boolean;
  groupable: boolean;
  enumValues?: string[];
}

export interface TenantEntityContext {
  entity: OntologyEntityName;
  terminology: EntityTerminology;
  fields: ExposedBdtInfo[];
}

export interface TenantContext {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  tenantDescription?: string;
  terminology: Record<OntologyEntityName, EntityTerminology>;
  groupTypes: TenantGroupType[];
  categories: TenantCategory[];
  policies: string[];
  hiddenFields: Set<string>;
  fieldLabels: Record<string, string>;
  entities: Record<OntologyEntityName, TenantEntityContext>;
}

export const filterValueSchema = z.union([
  z.string().max(200),
  z.number(),
  z.boolean(),
  z.array(z.union([z.string().max(200), z.number(), z.boolean()])).min(1).max(50),
]);

export const semanticFilterSchema = z.object({
  bdt: z.string().trim().min(1).max(80).describe('שם השדה העסקי (BDT) לפי הסכמה של הישות'),
  op: z.enum(FILTER_OPERATORS).describe('אופרטור ההשוואה'),
  value: filterValueSchema.describe('ערך הסינון (לתאריכים: מחרוזת ISO-8601)'),
});

export const semanticSortSchema = z.object({
  bdt: z.string().trim().min(1).max(80).describe('שם השדה העסקי (BDT) למיון'),
  direction: z.enum(['asc', 'desc']).default('asc').describe('כיוון מיון: asc או desc'),
});

export type SemanticFilter = z.infer<typeof semanticFilterSchema>;
export type SemanticSort = z.infer<typeof semanticSortSchema>;

export interface SemanticQueryRequest {
  entity: OntologyEntityName;
  filters?: SemanticFilter[];
  sort?: SemanticSort;
  page?: number;
  limit?: number;
  countOnly?: boolean;
  groupBy?: string;
}

export interface SemanticQueryGroupItem {
  value: string | boolean | null;
  label: string;
  count: number;
}

export interface SemanticQueryResult {
  entity: OntologyEntityName;
  entityLabel: EntityTerminology;
  summary: {
    totalCount: number;
    returnedCount: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  items?: Record<string, unknown>[];
  groups?: SemanticQueryGroupItem[];
}
