import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpAuthContext, UserRole } from '../../types';
import { getTenantContext } from '../ontology/contextLoader';
import {
  DEFAULT_QUERY_LIMIT,
  MAX_QUERY_LIMIT,
  OntologyResolutionError,
  executeSemanticQuery,
} from '../ontology/resolver';
import {
  ONTOLOGY_ENTITIES,
  TenantContext,
  semanticFilterSchema,
  semanticSortSchema,
} from '../ontology/types';

const ALLOWED_ROLES: UserRole[] = [
  UserRole.SuperAdmin,
  UserRole.Admin,
  UserRole.Scanner,
];

const buildDynamicQueryDescription = (ctx: TenantContext | null): string => {
  if (!ctx) {
    return (
      'תשאול סמנטי של ישויות המערכת (Participant, Entry, Event) עם סינון, מיון, ספירה (countOnly) וקיבוץ (groupBy). ' +
      'הפעל get_tenant_context לקבלת השדות הזמינים. דורש טוקן המשויך לארגון ספציפי.'
    );
  }

  const pTerm = ctx.terminology.Participant;
  const eTerm = ctx.terminology.Entry;
  const evTerm = ctx.terminology.Event;

  const participantFields = ctx.entities.Participant.fields
    .map((f) => f.bdt)
    .join(', ');
  const entryFields = ctx.entities.Entry.fields.map((f) => f.bdt).join(', ');
  const eventFields = ctx.entities.Event.fields.map((f) => f.bdt).join(', ');

  return (
    `תשאול נתוני הארגון "${ctx.tenantName}" באמצעות שדות עסקיים (BDTs) בלבד, כולל סינון, מיון, ספירה (countOnly) וקיבוץ (groupBy). ` +
    `ישויות זמינות: ` +
    `Participant (בארגון זה: ${pTerm.plural} / ${pTerm.singular}) — שדות: ${participantFields}; ` +
    `Entry (בארגון זה: ${eTerm.plural} של ${pTerm.plural}) — שדות: ${entryFields}; ` +
    `Event (בארגון זה: ${evTerm.plural} / ${evTerm.singular}) — שדות: ${eventFields}. ` +
    `לשאלות על "מי ה${pTerm.singular} שנכנס ראשון/אחרון" או "כמה ${pTerm.plural} נכנסו", השתמש בישות Entry.`
  );
};

export const registerQueryEntitiesTool = (
  server: McpServer,
  authContext: McpAuthContext,
  initialTenantContext: TenantContext | null
): void => {
  const canUse =
    ALLOWED_ROLES.includes(authContext.user.role) &&
    authContext.scopes.includes('read');

  if (!canUse) {
    return;
  }

  const title = initialTenantContext
    ? `תשאול ${initialTenantContext.terminology.Participant.plural}, ${initialTenantContext.terminology.Entry.plural} ו${initialTenantContext.terminology.Event.plural}`
    : 'תשאול סמנטי של ישויות הארגון';

  server.registerTool(
    'query_entities',
    {
      title,
      description: buildDynamicQueryDescription(initialTenantContext),
      inputSchema: {
        entity: z
          .enum(ONTOLOGY_ENTITIES)
          .describe('הישות לתשאול: Participant, Entry או Event'),
        filters: z
          .array(semanticFilterSchema)
          .max(15)
          .optional()
          .describe(
            'מערך תנאי סינון (AND). כל תנאי כולל bdt, op (eq/neq/in/contains/gt/gte/lt/lte) ו-value'
          ),
        sort: semanticSortSchema
          .optional()
          .describe('מיון התוצאות לפי שדה BDT וכיוון asc/desc'),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .default(1)
          .describe('מספר עמוד (ברירת מחדל: 1)'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_QUERY_LIMIT)
          .optional()
          .default(DEFAULT_QUERY_LIMIT)
          .describe(
            `מספר תוצאות בעמוד (ברירת מחדל: ${DEFAULT_QUERY_LIMIT}, מקסימום: ${MAX_QUERY_LIMIT})`
          ),
        countOnly: z
          .boolean()
          .optional()
          .default(false)
          .describe('אם true, מחזיר רק את סך הרשומות (totalCount) ללא פירוט השורות'),
        groupBy: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .optional()
          .describe(
            'שדה BDT לקיבוץ וספירה (למשל groupType, city, scanMethod, participantGroupType, eventCategory)'
          ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ entity, filters, sort, page, limit, countOnly, groupBy }) => {
      try {
        // Defense-in-depth authorization check
        if (
          !ALLOWED_ROLES.includes(authContext.user.role) ||
          !authContext.scopes.includes('read')
        ) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'אין לך הרשאה לבצע תשאול נתונים בארגון',
              },
            ],
          };
        }

        // Tenant ID is ALWAYS sourced strictly from the authenticated OAuth token
        if (!authContext.tenantId) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'תשאול סמנטי דורש טוקן MCP המשויך לארגון ספציפי (tenantId). נא לחבר מחדש את החיבור עם בחירת ארגון.',
              },
            ],
          };
        }

        const ctx =
          initialTenantContext ?? (await getTenantContext(authContext.tenantId));

        if (!ctx) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'הארגון המשויך לטוקן אינו פעיל או לא נמצא',
              },
            ],
          };
        }

        const result = await executeSemanticQuery(
          {
            entity,
            filters,
            sort,
            page,
            limit,
            countOnly,
            groupBy,
          },
          ctx
        );

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        if (error instanceof OntologyResolutionError) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: error.message,
              },
            ],
          };
        }

        console.error('MCP query_entities error:', error);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'שגיאה בשרת בעת ביצוע התשאול הסמנטי',
            },
          ],
        };
      }
    }
  );
};
