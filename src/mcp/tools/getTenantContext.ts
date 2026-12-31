import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpAuthContext, UserRole } from '../../types';
import { getTenantContext } from '../ontology/contextLoader';
import { TenantContext } from '../ontology/types';

const ALLOWED_ROLES: UserRole[] = [
  UserRole.SuperAdmin,
  UserRole.Admin,
  UserRole.Scanner,
];

export const registerGetTenantContextTool = (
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

  const orgSuffix = initialTenantContext
    ? ` של הארגון "${initialTenantContext.tenantName}"`
    : '';

  server.registerTool(
    'get_tenant_context',
    {
      title: `הקשר ומדיניות הארגון${orgSuffix}`,
      description:
        `מחזיר את השפה הארגונית (terminology), כללי המדיניות (policies), קבוצות (groupTypes), קטגוריות אירועים (categories) והשדות הזמינים (BDTs) לכל ישות${orgSuffix}. ` +
        'הפעל כלי זה לפני מענה על שאלות מדיניות, לפני סינון לפי קבוצה או קטגוריה, או כשאינך בטוח באילו שדות להשתמש ב-query_entities.',
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        if (
          !ALLOWED_ROLES.includes(authContext.user.role) ||
          !authContext.scopes.includes('read')
        ) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'אין לך הרשאה לצפות בהגדרות הארגון',
              },
            ],
          };
        }

        if (!authContext.tenantId) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'כלי זה דורש טוקן MCP המשויך לארגון ספציפי (tenantId). נא לחבר מחדש את החיבור עם בחירת ארגון.',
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

        const payload = {
          tenant: {
            slug: ctx.tenantSlug,
            name: ctx.tenantName,
            description: ctx.tenantDescription,
          },
          terminology: ctx.terminology,
          policies: ctx.policies,
          groupTypes: ctx.groupTypes.map((g) => ({
            key: g.key,
            label: g.label,
          })),
          categories: ctx.categories.map((c) => ({
            key: c.key,
            displayName: c.display_name,
            description: c.description,
          })),
          entities: ctx.entities,
        };

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2),
            },
          ],
        };
      } catch (error) {
        console.error('MCP get_tenant_context error:', error);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'שגיאה בשרת בעת טעינת הקשר הארגון',
            },
          ],
        };
      }
    }
  );
};
