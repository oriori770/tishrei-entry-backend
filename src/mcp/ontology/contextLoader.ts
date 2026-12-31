import mongoose from 'mongoose';
import { TenantModel } from '../../models/Tenant';
import {
  EntityTerminology,
  OntologyEntityName,
  TenantCategory,
  TenantGroupType,
} from '../../types';
import { DEFAULT_TERMINOLOGY, ENTITY_SCHEMA_REGISTRY } from './schemaRegistry';
import {
  ExposedBdtInfo,
  ONTOLOGY_ENTITIES,
  TenantContext,
  TenantEntityContext,
} from './types';

interface CacheEntry {
  context: TenantContext;
  expiresAt: number;
}

const DEFAULT_CACHE_TTL_MS = 60_000;
const tenantContextCache = new Map<string, CacheEntry>();

const getCacheTtlMs = (): number => {
  const parsed = Number(process.env.MCP_ONTOLOGY_CACHE_TTL_MS);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return parsed;
  }
  return DEFAULT_CACHE_TTL_MS;
};

/**
 * Maps Entry BDTs that mirror Participant attributes so hiding e.g. "phone"
 * on Participant also hides "participantPhone" on Entry.
 */
const ENTRY_TO_PARTICIPANT_BDT: Record<string, string> = {
  participantFullName: 'fullName',
  participantFirstName: 'firstName',
  participantLastName: 'lastName',
  participantPhone: 'phone',
  participantCity: 'city',
  participantGroupType: 'groupType',
  participantIsApproved: 'isApproved',
};

export const isFieldHidden = (
  entity: OntologyEntityName,
  bdt: string,
  hiddenFields: Set<string>
): boolean => {
  if (hiddenFields.has(`${entity}.${bdt}`) || hiddenFields.has(bdt)) {
    return true;
  }
  if (entity === 'Entry') {
    const mirrored = ENTRY_TO_PARTICIPANT_BDT[bdt];
    if (
      mirrored &&
      (hiddenFields.has(`Participant.${mirrored}`) || hiddenFields.has(mirrored))
    ) {
      return true;
    }
  }
  return false;
};

const normalizeFieldLabels = (
  raw: unknown
): Record<string, string> => {
  const result: Record<string, string> = {};
  if (!raw) return result;
  if (raw instanceof Map) {
    for (const [k, v] of raw.entries()) {
      if (typeof k === 'string' && typeof v === 'string' && v.trim()) {
        result[k.trim()] = v.trim();
      }
    }
    return result;
  }
  if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        result[k.trim()] = v.trim();
      }
    }
  }
  return result;
};

const resolveFieldLabel = (
  entity: OntologyEntityName,
  bdt: string,
  defaultLabel: string,
  fieldLabels: Record<string, string>
): string => {
  const exact = fieldLabels[`${entity}.${bdt}`];
  if (exact) return exact;
  const shared = fieldLabels[bdt];
  if (shared) return shared;
  if (entity === 'Entry') {
    const mirrored = ENTRY_TO_PARTICIPANT_BDT[bdt];
    if (mirrored) {
      return (
        fieldLabels[`Participant.${mirrored}`] ||
        fieldLabels[mirrored] ||
        defaultLabel
      );
    }
  }
  return defaultLabel;
};

const sanitizeTerminology = (
  raw: Partial<Record<OntologyEntityName, Partial<EntityTerminology>>> | undefined
): Record<OntologyEntityName, EntityTerminology> => {
  const resolved = {} as Record<OntologyEntityName, EntityTerminology>;
  for (const entity of ONTOLOGY_ENTITIES) {
    const fallback = DEFAULT_TERMINOLOGY[entity];
    const custom = raw?.[entity];
    const singular =
      typeof custom?.singular === 'string' && custom.singular.trim()
        ? custom.singular.trim().slice(0, 60)
        : fallback.singular;
    const plural =
      typeof custom?.plural === 'string' && custom.plural.trim()
        ? custom.plural.trim().slice(0, 60)
        : fallback.plural;
    resolved[entity] = { singular, plural };
  }
  return resolved;
};

const buildPolicies = (
  settings: { requireParticipantApproval?: boolean; allowManualEntry?: boolean } | undefined,
  terminology: Record<OntologyEntityName, EntityTerminology>,
  customPolicies: unknown
): string[] => {
  const policies: string[] = [];
  const pSingular = terminology.Participant.singular;
  const pPlural = terminology.Participant.plural;

  if (settings?.requireParticipantApproval) {
    policies.push(`נדרש אישור מנהל לפני ש${pSingular} חדש יכול להיכנס לאירועים.`);
  } else {
    policies.push(`אין חובת אישור מוקדם ל${pPlural} חדשים לפני כניסה.`);
  }

  if (settings?.allowManualEntry === false) {
    policies.push(
      'כניסה ידנית (manual) חסומה בארגון זה — כניסה מותרת באמצעות סריקת ברקוד/QR בלבד.'
    );
  } else {
    policies.push(
      'מותר לבצע רישום כניסה ידני (manual) בנוסף לסריקת ברקוד/QR.'
    );
  }

  if (Array.isArray(customPolicies)) {
    for (const rawPolicy of customPolicies.slice(0, 20)) {
      if (typeof rawPolicy === 'string' && rawPolicy.trim()) {
        policies.push(rawPolicy.trim().slice(0, 300));
      }
    }
  }

  return policies;
};

export const invalidateTenantContext = (tenantId: string): void => {
  tenantContextCache.delete(tenantId);
};

export const clearTenantContextCache = (): void => {
  tenantContextCache.clear();
};

export const getTenantContext = async (
  tenantId: string
): Promise<TenantContext | null> => {
  if (!tenantId || !mongoose.Types.ObjectId.isValid(tenantId)) {
    return null;
  }

  const ttlMs = getCacheTtlMs();
  const cached = tenantContextCache.get(tenantId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.context;
  }

  const tenant = await TenantModel.findById(tenantId).lean();
  if (!tenant || !tenant.isActive) {
    tenantContextCache.delete(tenantId);
    return null;
  }

  const terminology = sanitizeTerminology(tenant.ontology?.terminology);
  const fieldLabels = normalizeFieldLabels(tenant.ontology?.fieldLabels);
  const hiddenFields = new Set<string>(
    Array.isArray(tenant.ontology?.hiddenFields)
      ? tenant.ontology!.hiddenFields
          .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
          .map((f) => f.trim())
      : []
  );

  const activeGroupTypes: TenantGroupType[] = (tenant.groupTypes || []).filter(
    (g) => g.isActive !== false
  );
  const activeCategories: TenantCategory[] = (tenant.categories || []).filter(
    (c) => c.is_active !== false
  );
  const policies = buildPolicies(
    tenant.settings,
    terminology,
    tenant.ontology?.policies
  );

  const entities = {} as Record<OntologyEntityName, TenantEntityContext>;
  for (const entity of ONTOLOGY_ENTITIES) {
    const defs = ENTITY_SCHEMA_REGISTRY[entity];
    const fields: ExposedBdtInfo[] = [];

    for (const def of defs) {
      if (isFieldHidden(entity, def.bdt, hiddenFields)) {
        continue;
      }

      let enumValues: string[] | undefined = def.enumValues
        ? [...def.enumValues]
        : undefined;

      if (def.bdt === 'groupType' || def.bdt === 'participantGroupType') {
        enumValues = activeGroupTypes.map((g) => g.key);
      } else if (def.bdt === 'category' || def.bdt === 'eventCategory') {
        enumValues = activeCategories.map((c) => c.key);
      }

      fields.push({
        bdt: def.bdt,
        label: resolveFieldLabel(entity, def.bdt, def.defaultLabel, fieldLabels),
        type: def.type,
        description: def.description,
        allowedOps: [...def.allowedOps],
        sortable: def.sortable,
        groupable: def.groupable,
        ...(enumValues && enumValues.length > 0 ? { enumValues } : {}),
      });
    }

    entities[entity] = {
      entity,
      terminology: terminology[entity],
      fields,
    };
  }

  const context: TenantContext = {
    tenantId: tenant._id.toString(),
    tenantSlug: tenant.slug,
    tenantName: tenant.name,
    tenantDescription: tenant.description || undefined,
    terminology,
    groupTypes: activeGroupTypes,
    categories: activeCategories,
    policies,
    hiddenFields,
    fieldLabels,
    entities,
  };

  if (ttlMs > 0) {
    tenantContextCache.set(tenantId, {
      context,
      expiresAt: Date.now() + ttlMs,
    });
  }

  return context;
};
