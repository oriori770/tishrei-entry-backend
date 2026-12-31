import mongoose, { PipelineStage } from 'mongoose';
import { EntryModel } from '../../models/Entry';
import { EventModel } from '../../models/Event';
import { ParticipantModel } from '../../models/Participant';
import { UserModel } from '../../models/User';
import { OntologyEntityName } from '../../types';
import { isFieldHidden } from './contextLoader';
import { getBdtDefinition } from './schemaRegistry';
import {
  BdtDefinition,
  SemanticFilter,
  SemanticQueryGroupItem,
  SemanticQueryRequest,
  SemanticQueryResult,
  SemanticSort,
  TenantContext,
} from './types';

export class OntologyResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OntologyResolutionError';
  }
}

export const MAX_QUERY_LIMIT = 100;
export const DEFAULT_QUERY_LIMIT = 50;

export const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const getExposedBdtNames = (
  ctx: TenantContext,
  entity: OntologyEntityName
): string[] => {
  return ctx.entities[entity].fields.map((f) => f.bdt);
};

const assertExposedBdt = (
  ctx: TenantContext,
  entity: OntologyEntityName,
  bdt: string
): BdtDefinition => {
  const def = getBdtDefinition(entity, bdt);
  if (!def || isFieldHidden(entity, bdt, ctx.hiddenFields)) {
    const validFields = getExposedBdtNames(ctx, entity).join(', ');
    throw new OntologyResolutionError(
      `השדה "${bdt}" אינו קיים או אינו זמין עבור ישות ${entity}. שדות זמינים: ${validFields}`
    );
  }
  return def;
};

const resolveGroupTypeMatches = (
  rawValue: string,
  ctx: TenantContext
): string[] => {
  const normalized = rawValue.trim();
  const lower = normalized.toLowerCase();
  const matched = ctx.groupTypes.find(
    (g) =>
      g.key.toLowerCase() === lower || g.label.trim().toLowerCase() === lower
  );
  if (matched) {
    return Array.from(new Set([matched.key, matched.label]));
  }
  return [normalized];
};

const resolveCategoryMatches = (
  rawValue: string,
  ctx: TenantContext
): string[] => {
  const normalized = rawValue.trim();
  const lower = normalized.toLowerCase();
  const matched = ctx.categories.find(
    (c) =>
      c.key.toLowerCase() === lower ||
      c.display_name.trim().toLowerCase() === lower
  );
  if (matched) {
    return Array.from(new Set([matched.key, matched.display_name]));
  }
  return [normalized];
};

const resolveGroupTypeLabel = (
  rawValue: string | null | undefined,
  ctx: TenantContext
): string | null => {
  if (!rawValue) return null;
  const lower = rawValue.trim().toLowerCase();
  const matched = ctx.groupTypes.find(
    (g) =>
      g.key.toLowerCase() === lower || g.label.trim().toLowerCase() === lower
  );
  return matched ? matched.label : rawValue;
};

const resolveCategoryLabel = (
  rawValue: string | null | undefined,
  ctx: TenantContext
): string | null => {
  if (!rawValue) return null;
  const lower = rawValue.trim().toLowerCase();
  const matched = ctx.categories.find(
    (c) =>
      c.key.toLowerCase() === lower ||
      c.display_name.trim().toLowerCase() === lower
  );
  return matched ? matched.display_name : rawValue;
};

const coerceScalarValue = (
  def: BdtDefinition,
  rawValue: unknown
): unknown => {
  switch (def.type) {
    case 'id': {
      if (typeof rawValue !== 'string' || !mongoose.Types.ObjectId.isValid(rawValue.trim())) {
        throw new OntologyResolutionError(
          `הערך עבור השדה "${def.bdt}" חייב להיות מזהה ObjectId תקין`
        );
      }
      return new mongoose.Types.ObjectId(rawValue.trim());
    }
    case 'date': {
      if (typeof rawValue !== 'string' && typeof rawValue !== 'number') {
        throw new OntologyResolutionError(
          `הערך עבור השדה "${def.bdt}" חייב להיות תאריך בפורמט ISO-8601`
        );
      }
      const date = new Date(rawValue);
      if (Number.isNaN(date.getTime())) {
        throw new OntologyResolutionError(
          `תאריך לא תקין עבור השדה "${def.bdt}": "${String(rawValue)}"`
        );
      }
      return date;
    }
    case 'boolean': {
      if (typeof rawValue === 'boolean') return rawValue;
      if (typeof rawValue === 'string') {
        const lower = rawValue.trim().toLowerCase();
        if (lower === 'true') return true;
        if (lower === 'false') return false;
      }
      throw new OntologyResolutionError(
        `הערך עבור השדה "${def.bdt}" חייב להיות ערך בוליאני (true/false)`
      );
    }
    case 'enum': {
      if (typeof rawValue !== 'string' || !rawValue.trim()) {
        throw new OntologyResolutionError(
          `הערך עבור השדה "${def.bdt}" חייב להיות מחרוזת לא ריקה`
        );
      }
      const trimmed = rawValue.trim();
      if (def.enumValues && !def.enumValues.includes(trimmed)) {
        throw new OntologyResolutionError(
          `ערך לא תקין "${trimmed}" עבור השדה "${def.bdt}". ערכים מותרים: ${def.enumValues.join(', ')}`
        );
      }
      return trimmed;
    }
    case 'string':
    case 'fullname': {
      if (typeof rawValue !== 'string') {
        throw new OntologyResolutionError(
          `הערך עבור השדה "${def.bdt}" חייב להיות מחרוזת`
        );
      }
      return rawValue.trim();
    }
  }
};

const buildFullNameCondition = (
  entity: OntologyEntityName,
  op: SemanticFilter['op'],
  rawValue: string
): Record<string, unknown> => {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new OntologyResolutionError('ערך חיפוש לשם מלא לא יכול להיות ריק');
  }

  if (entity === 'Participant') {
    if (op === 'eq') {
      return {
        $expr: {
          $eq: [
            {
              $toLower: {
                $trim: {
                  input: {
                    $concat: [
                      { $ifNull: ['$name', ''] },
                      ' ',
                      { $ifNull: ['$family', ''] },
                    ],
                  },
                },
              },
            },
            trimmed.toLowerCase(),
          ],
        },
      };
    }

    const tokens = trimmed.split(/\s+/).filter(Boolean).slice(0, 4);
    if (tokens.length === 1) {
      const rx = { $regex: escapeRegex(tokens[0]), $options: 'i' };
      return { $or: [{ name: rx }, { family: rx }] };
    }
    return {
      $and: tokens.map((token) => {
        const rx = { $regex: escapeRegex(token), $options: 'i' };
        return { $or: [{ name: rx }, { family: rx }] };
      }),
    };
  }

  // Entry uses computed _participantFullName field after $lookup
  if (op === 'eq') {
    return {
      _participantFullName: {
        $regex: `^${escapeRegex(trimmed)}$`,
        $options: 'i',
      },
    };
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean).slice(0, 4);
  if (tokens.length === 1) {
    return {
      _participantFullName: { $regex: escapeRegex(tokens[0]), $options: 'i' },
    };
  }
  return {
    $and: tokens.map((token) => ({
      _participantFullName: { $regex: escapeRegex(token), $options: 'i' },
    })),
  };
};

const translateSingleFilter = (
  entity: OntologyEntityName,
  filter: SemanticFilter,
  ctx: TenantContext
): { def: BdtDefinition; condition: Record<string, unknown> } => {
  const def = assertExposedBdt(ctx, entity, filter.bdt);

  if (!def.allowedOps.includes(filter.op)) {
    throw new OntologyResolutionError(
      `האופרטור "${filter.op}" אינו נתמך עבור השדה "${def.bdt}". אופרטורים מותרים: ${def.allowedOps.join(', ')}`
    );
  }

  if (def.type === 'fullname') {
    const val = coerceScalarValue(def, filter.value) as string;
    return {
      def,
      condition: buildFullNameCondition(entity, filter.op, val),
    };
  }

  const path = def.mongoPath;
  const isGroupTypeField =
    def.bdt === 'groupType' || def.bdt === 'participantGroupType';
  const isCategoryField =
    def.bdt === 'category' || def.bdt === 'eventCategory';

  if (filter.op === 'in') {
    if (!Array.isArray(filter.value) || filter.value.length === 0) {
      throw new OntologyResolutionError(
        `האופרטור "in" עבור השדה "${def.bdt}" דורש מערך לא ריק של ערכים`
      );
    }
    const coercedValues: unknown[] = [];
    for (const item of filter.value) {
      const coerced = coerceScalarValue(def, item);
      if (isGroupTypeField && typeof coerced === 'string') {
        coercedValues.push(...resolveGroupTypeMatches(coerced, ctx));
      } else if (isCategoryField && typeof coerced === 'string') {
        coercedValues.push(...resolveCategoryMatches(coerced, ctx));
      } else {
        coercedValues.push(coerced);
      }
    }
    return {
      def,
      condition: { [path]: { $in: Array.from(new Set(coercedValues)) } },
    };
  }

  if (Array.isArray(filter.value)) {
    throw new OntologyResolutionError(
      `האופרטור "${filter.op}" עבור השדה "${def.bdt}" מצפה לערך בודד ולא למערך`
    );
  }

  const coerced = coerceScalarValue(def, filter.value);

  if (filter.op === 'contains') {
    const str = coerced as string;
    if (!str) {
      throw new OntologyResolutionError(
        `ערך החיפוש עבור השדה "${def.bdt}" לא יכול להיות ריק`
      );
    }
    return {
      def,
      condition: { [path]: { $regex: escapeRegex(str), $options: 'i' } },
    };
  }

  if (isGroupTypeField && typeof coerced === 'string') {
    const aliases = resolveGroupTypeMatches(coerced, ctx);
    if (filter.op === 'eq') {
      return {
        def,
        condition:
          aliases.length > 1 ? { [path]: { $in: aliases } } : { [path]: aliases[0] },
      };
    }
    if (filter.op === 'neq') {
      return {
        def,
        condition:
          aliases.length > 1
            ? { [path]: { $nin: aliases } }
            : { [path]: { $ne: aliases[0] } },
      };
    }
  }

  if (isCategoryField && typeof coerced === 'string') {
    const aliases = resolveCategoryMatches(coerced, ctx);
    if (filter.op === 'eq') {
      return {
        def,
        condition:
          aliases.length > 1 ? { [path]: { $in: aliases } } : { [path]: aliases[0] },
      };
    }
    if (filter.op === 'neq') {
      return {
        def,
        condition:
          aliases.length > 1
            ? { [path]: { $nin: aliases } }
            : { [path]: { $ne: aliases[0] } },
      };
    }
  }

  switch (filter.op) {
    case 'eq':
      return { def, condition: { [path]: coerced } };
    case 'neq':
      return { def, condition: { [path]: { $ne: coerced } } };
    case 'gt':
      return { def, condition: { [path]: { $gt: coerced } } };
    case 'gte':
      return { def, condition: { [path]: { $gte: coerced } } };
    case 'lt':
      return { def, condition: { [path]: { $lt: coerced } } };
    case 'lte':
      return { def, condition: { [path]: { $lte: coerced } } };
  }
};

export interface TranslatedFilters {
  preLookup: Record<string, unknown>[];
  postLookup: Record<string, unknown>[];
}

export const translateSemanticFilters = (
  entity: OntologyEntityName,
  filters: SemanticFilter[] | undefined,
  ctx: TenantContext
): TranslatedFilters => {
  const preLookup: Record<string, unknown>[] = [];
  const postLookup: Record<string, unknown>[] = [];

  if (!filters || filters.length === 0) {
    return { preLookup, postLookup };
  }

  for (const filter of filters) {
    const { def, condition } = translateSingleFilter(entity, filter, ctx);
    if (entity === 'Entry' && def.stage === 'postLookup') {
      postLookup.push(condition);
    } else {
      preLookup.push(condition);
    }
  }

  return { preLookup, postLookup };
};

const translateSort = (
  entity: OntologyEntityName,
  sort: SemanticSort | undefined,
  ctx: TenantContext
): Record<string, 1 | -1> => {
  if (!sort) {
    if (entity === 'Entry') return { entryTime: 1 };
    if (entity === 'Event') return { date: -1 };
    return { createdAt: -1 };
  }

  const def = assertExposedBdt(ctx, entity, sort.bdt);
  if (!def.sortable) {
    throw new OntologyResolutionError(
      `לא ניתן למיין לפי השדה "${def.bdt}" בישות ${entity}`
    );
  }

  const dir: 1 | -1 = sort.direction === 'desc' ? -1 : 1;

  if (entity === 'Participant' && def.bdt === 'fullName') {
    return { name: dir, family: dir };
  }

  return { [def.mongoPath]: dir };
};

const formatGroupLabel = (
  def: BdtDefinition,
  rawValue: unknown,
  ctx: TenantContext
): string => {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return 'לא מוגדר';
  }
  if (typeof rawValue === 'boolean') {
    return rawValue ? 'כן' : 'לא';
  }
  const strVal = String(rawValue);
  if (def.bdt === 'groupType' || def.bdt === 'participantGroupType') {
    return resolveGroupTypeLabel(strVal, ctx) || strVal;
  }
  if (def.bdt === 'category' || def.bdt === 'eventCategory') {
    return resolveCategoryLabel(strVal, ctx) || strVal;
  }
  if (def.bdt === 'scanMethod') {
    return strVal === 'barcode' ? 'סריקת ברקוד/QR' : strVal === 'manual' ? 'ידני' : strVal;
  }
  return strVal;
};

const toIsoOrNull = (val: unknown): string | null => {
  if (!val) return null;
  const d = new Date(val as string | number | Date);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export const normalizeDocument = (
  entity: OntologyEntityName,
  doc: Record<string, any>,
  ctx: TenantContext
): Record<string, unknown> => {
  const exposedSet = new Set(getExposedBdtNames(ctx, entity));
  const out: Record<string, unknown> = {};

  if (entity === 'Participant') {
    if (exposedSet.has('id')) out.id = doc._id?.toString() ?? null;
    if (exposedSet.has('fullName')) {
      out.fullName = `${doc.name || ''} ${doc.family || ''}`.trim();
    }
    if (exposedSet.has('firstName')) out.firstName = doc.name ?? null;
    if (exposedSet.has('lastName')) out.lastName = doc.family ?? null;
    if (exposedSet.has('phone')) out.phone = doc.phone ?? null;
    if (exposedSet.has('city')) out.city = doc.city ?? null;
    if (exposedSet.has('groupType')) {
      out.groupType = doc.groupType ?? null;
      out.groupTypeLabel = resolveGroupTypeLabel(doc.groupType, ctx);
    }
    if (exposedSet.has('isApproved')) out.isApproved = Boolean(doc.isApproved);
    if (exposedSet.has('createdAt')) out.createdAt = toIsoOrNull(doc.createdAt);
    return out;
  }

  if (entity === 'Event') {
    if (exposedSet.has('id')) out.id = doc._id?.toString() ?? null;
    if (exposedSet.has('name')) out.name = doc.name ?? null;
    if (exposedSet.has('date')) out.date = toIsoOrNull(doc.date);
    if (exposedSet.has('description')) out.description = doc.description || null;
    if (exposedSet.has('isActive')) out.isActive = Boolean(doc.isActive);
    if (exposedSet.has('category')) {
      out.category = doc.category ?? null;
      out.categoryLabel = resolveCategoryLabel(doc.category, ctx);
    }
    if (exposedSet.has('timeBucket')) out.timeBucket = doc.time_bucket ?? null;
    if (exposedSet.has('createdAt')) out.createdAt = toIsoOrNull(doc.createdAt);
    return out;
  }

  // Entry
  const participant = doc._participant || null;
  const event = doc._event || null;

  if (exposedSet.has('id')) out.id = doc._id?.toString() ?? null;
  if (exposedSet.has('entryTime')) out.entryTime = toIsoOrNull(doc.entryTime);
  if (exposedSet.has('scanMethod')) out.scanMethod = doc.method ?? null;
  if (exposedSet.has('eventId')) out.eventId = doc.eventId?.toString() ?? null;
  if (exposedSet.has('participantId')) {
    out.participantId = doc.participantId?.toString() ?? null;
  }
  if (exposedSet.has('eventName')) out.eventName = event?.name ?? null;
  if (exposedSet.has('eventDate')) out.eventDate = toIsoOrNull(event?.date);
  if (exposedSet.has('eventCategory')) {
    out.eventCategory = event?.category ?? null;
    out.eventCategoryLabel = resolveCategoryLabel(event?.category, ctx);
  }
  if (exposedSet.has('participantFullName')) {
    out.participantFullName =
      doc._participantFullName ||
      (participant
        ? `${participant.name || ''} ${participant.family || ''}`.trim()
        : null);
  }
  if (exposedSet.has('participantFirstName')) {
    out.participantFirstName = participant?.name ?? null;
  }
  if (exposedSet.has('participantLastName')) {
    out.participantLastName = participant?.family ?? null;
  }
  if (exposedSet.has('participantPhone')) {
    out.participantPhone = participant?.phone ?? null;
  }
  if (exposedSet.has('participantCity')) {
    out.participantCity = participant?.city ?? null;
  }
  if (exposedSet.has('participantGroupType')) {
    out.participantGroupType = participant?.groupType ?? null;
    out.participantGroupTypeLabel = resolveGroupTypeLabel(
      participant?.groupType,
      ctx
    );
  }
  if (exposedSet.has('participantIsApproved')) {
    out.participantIsApproved =
      participant?.isApproved !== undefined
        ? Boolean(participant.isApproved)
        : null;
  }
  if (exposedSet.has('scannerName')) {
    out.scannerName = doc._scannerName ?? null;
  }

  return out;
};

const combineAndConditions = (
  conditions: Record<string, unknown>[]
): Record<string, unknown> => {
  if (conditions.length === 0) return {};
  if (conditions.length === 1) return conditions[0];
  return { $and: conditions };
};

const buildEntryLookupStages = (
  tenantObjectId: mongoose.Types.ObjectId
): PipelineStage[] => {
  const participantsCol = ParticipantModel.collection.name;
  const eventsCol = EventModel.collection.name;
  const usersCol = UserModel.collection.name;

  return [
    {
      $lookup: {
        from: participantsCol,
        let: { pid: '$participantId' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$_id', '$$pid'] },
                  { $eq: ['$tenantId', tenantObjectId] },
                ],
              },
            },
          },
          {
            // Explicitly project safe fields only — never barcode
            $project: {
              name: 1,
              family: 1,
              phone: 1,
              city: 1,
              groupType: 1,
              isApproved: 1,
            },
          },
        ],
        as: '_participantArr',
      },
    },
    {
      $lookup: {
        from: eventsCol,
        let: { eid: '$eventId' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ['$_id', '$$eid'] },
                  { $eq: ['$tenantId', tenantObjectId] },
                ],
              },
            },
          },
          {
            $project: {
              name: 1,
              date: 1,
              category: 1,
              isActive: 1,
            },
          },
        ],
        as: '_eventArr',
      },
    },
    {
      $lookup: {
        from: usersCol,
        let: { sid: '$scannerId' },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ['$_id', '$$sid'] },
            },
          },
          {
            // Never project password or reset tokens
            $project: {
              name: 1,
              username: 1,
            },
          },
        ],
        as: '_scannerArr',
      },
    },
    {
      $addFields: {
        _participant: { $arrayElemAt: ['$_participantArr', 0] },
        _event: { $arrayElemAt: ['$_eventArr', 0] },
        _scanner: { $arrayElemAt: ['$_scannerArr', 0] },
      },
    },
    {
      $addFields: {
        _participantFullName: {
          $cond: [
            { $ifNull: ['$_participant', false] },
            {
              $trim: {
                input: {
                  $concat: [
                    { $ifNull: ['$_participant.name', ''] },
                    ' ',
                    { $ifNull: ['$_participant.family', ''] },
                  ],
                },
              },
            },
            null,
          ],
        },
        _scannerName: {
          $ifNull: ['$_scanner.name', '$_scanner.username'],
        },
      },
    },
  ];
};

export const executeSemanticQuery = async (
  request: SemanticQueryRequest,
  ctx: TenantContext
): Promise<SemanticQueryResult> => {
  const { entity, filters, sort, countOnly = false, groupBy } = request;
  const safePage = Math.max(1, Math.floor(request.page ?? 1));
  const safeLimit = Math.min(
    MAX_QUERY_LIMIT,
    Math.max(1, Math.floor(request.limit ?? DEFAULT_QUERY_LIMIT))
  );
  const skip = (safePage - 1) * safeLimit;
  const tenantObjectId = new mongoose.Types.ObjectId(ctx.tenantId);

  const translated = translateSemanticFilters(entity, filters, ctx);
  const entityLabel = ctx.terminology[entity];

  let groupByDef: BdtDefinition | undefined;
  if (groupBy) {
    groupByDef = assertExposedBdt(ctx, entity, groupBy);
    if (!groupByDef.groupable) {
      throw new OntologyResolutionError(
        `לא ניתן לקבץ (groupBy) לפי השדה "${groupByDef.bdt}" בישות ${entity}`
      );
    }
  }

  const mongoSort = translateSort(entity, sort, ctx);

  // Flat collections: Participant and Event
  if (entity === 'Participant' || entity === 'Event') {
    const Model: mongoose.Model<any> =
      entity === 'Participant' ? ParticipantModel : EventModel;
    const matchFilter = combineAndConditions([
      { tenantId: tenantObjectId },
      ...translated.preLookup,
    ]);

    if (groupByDef) {
      const groupRows = await Model.aggregate([
        { $match: matchFilter },
        {
          $group: {
            _id: `$${groupByDef.mongoPath}`,
            count: { $sum: 1 },
          },
        },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 100 },
      ]);

      const totalCount = groupRows.reduce((acc, r) => acc + (r.count || 0), 0);
      const groups: SemanticQueryGroupItem[] = groupRows.map((row) => ({
        value:
          row._id instanceof mongoose.Types.ObjectId
            ? row._id.toString()
            : row._id ?? null,
        label: formatGroupLabel(groupByDef!, row._id, ctx),
        count: row.count,
      }));

      return {
        entity,
        entityLabel,
        summary: {
          totalCount,
          returnedCount: groups.length,
          page: 1,
          limit: 100,
          totalPages: groups.length > 0 ? 1 : 0,
        },
        groups,
      };
    }

    if (countOnly) {
      const totalCount = await Model.countDocuments(matchFilter);
      return {
        entity,
        entityLabel,
        summary: {
          totalCount,
          returnedCount: 0,
          page: 1,
          limit: 0,
          totalPages: 0,
        },
      };
    }

    const projection =
      entity === 'Participant'
        ? 'name family phone city groupType isApproved createdAt'
        : 'name date description isActive category time_bucket createdAt';

    const [docs, totalCount] = await Promise.all([
      Model.find(matchFilter)
        .select(projection)
        .sort(mongoSort)
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      Model.countDocuments(matchFilter),
    ]);

    const items = docs.map((doc: Record<string, any>) =>
      normalizeDocument(entity, doc, ctx)
    );
    const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / safeLimit);

    return {
      entity,
      entityLabel,
      summary: {
        totalCount,
        returnedCount: items.length,
        page: safePage,
        limit: safeLimit,
        totalPages,
      },
      items,
    };
  }

  // Entry collection (requires $lookup joins for Participant, Event, Scanner)
  const preMatch = combineAndConditions([
    { tenantId: tenantObjectId },
    ...translated.preLookup,
  ]);

  // Fast path: countOnly with only pre-lookup filters avoids $lookup entirely
  if (countOnly && translated.postLookup.length === 0) {
    const totalCount = await EntryModel.countDocuments(preMatch);
    return {
      entity,
      entityLabel,
      summary: {
        totalCount,
        returnedCount: 0,
        page: 1,
        limit: 0,
        totalPages: 0,
      },
    };
  }

  const pipeline: PipelineStage[] = [
    { $match: preMatch },
    ...buildEntryLookupStages(tenantObjectId),
  ];

  if (translated.postLookup.length > 0) {
    pipeline.push({ $match: combineAndConditions(translated.postLookup) });
  }

  if (groupByDef) {
    pipeline.push(
      {
        $group: {
          _id: `$${groupByDef.mongoPath}`,
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1, _id: 1 } },
      { $limit: 100 }
    );

    const groupRows = await EntryModel.aggregate(pipeline);
    const totalCount = groupRows.reduce((acc, r) => acc + (r.count || 0), 0);
    const groups: SemanticQueryGroupItem[] = groupRows.map((row) => ({
      value:
        row._id instanceof mongoose.Types.ObjectId
          ? row._id.toString()
          : row._id ?? null,
      label: formatGroupLabel(groupByDef!, row._id, ctx),
      count: row.count,
    }));

    return {
      entity,
      entityLabel,
      summary: {
        totalCount,
        returnedCount: groups.length,
        page: 1,
        limit: 100,
        totalPages: groups.length > 0 ? 1 : 0,
      },
      groups,
    };
  }

  if (countOnly) {
    pipeline.push({ $count: 'total' });
    const [countDoc] = await EntryModel.aggregate(pipeline);
    const totalCount = countDoc?.total ?? 0;
    return {
      entity,
      entityLabel,
      summary: {
        totalCount,
        returnedCount: 0,
        page: 1,
        limit: 0,
        totalPages: 0,
      },
    };
  }

  pipeline.push({
    $facet: {
      total: [{ $count: 'count' }],
      items: [{ $sort: mongoSort }, { $skip: skip }, { $limit: safeLimit }],
    },
  });

  const [facetResult] = await EntryModel.aggregate(pipeline);
  const totalCount: number = facetResult?.total?.[0]?.count ?? 0;
  const rawItems: Record<string, any>[] = facetResult?.items ?? [];
  const items = rawItems.map((doc) => normalizeDocument('Entry', doc, ctx));
  const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / safeLimit);

  return {
    entity,
    entityLabel,
    summary: {
      totalCount,
      returnedCount: items.length,
      page: safePage,
      limit: safeLimit,
      totalPages,
    },
    items,
  };
};
