import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import mongoose from 'mongoose';
import { z } from 'zod';
import { EntryModel } from '../../models/Entry';
import { EventModel } from '../../models/Event';
import { McpAuthContext, UserRole } from '../../types';
import { isFieldHidden } from '../ontology/contextLoader';
import { TenantContext } from '../ontology/types';

const ALLOWED_ROLES: UserRole[] = [
  UserRole.SuperAdmin,
  UserRole.Admin,
  UserRole.Scanner,
];

const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const formatEventSummary = (event: any) => ({
  eventId: event._id.toString(),
  name: event.name,
  date: event.date ? new Date(event.date).toISOString() : null,
  isActive: Boolean(event.isActive),
  description: event.description || undefined,
});

export const registerGetEventAttendeesTool = (
  server: McpServer,
  authContext: McpAuthContext,
  tenantContext?: TenantContext | null
): void => {
  const canUse =
    ALLOWED_ROLES.includes(authContext.user.role) &&
    authContext.scopes.includes('read');

  if (!canUse) {
    return;
  }

  const pPlural = tenantContext?.terminology.Participant.plural || 'משתתפים';
  const evSingular = tenantContext?.terminology.Event.singular || 'אירוע';
  const evPlural = tenantContext?.terminology.Event.plural || 'אירועים';

  server.registerTool(
    'get_event_attendees',
    {
      title: `${pPlural} שהגיעו ל${evSingular}`,
      description:
        `מחזיר את רשימת כל ה${pPlural} שהגיעו (נרשמה להם כניסה) ל${evSingular} מסוים. ניתן להעביר eventId (מזהה ה${evSingular}) או eventName (שם ה${evSingular} או חלק ממנו). אם לא מועבר אף אחד מהם, הכלי יחזיר את רשימת ה${evPlural} האחרונים כדי שניתן יהיה לבחור.`,
      inputSchema: {
        eventId: z
          .string()
          .trim()
          .optional()
          .describe('מזהה האירוע (MongoDB ObjectId)'),
        eventName: z
          .string()
          .trim()
          .optional()
          .describe('שם האירוע או חלק ממנו לחיפוש'),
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
          .max(200)
          .optional()
          .default(100)
          .describe('מספר תוצאות בעמוד (ברירת מחדל: 100, מקסימום: 200)'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ eventId, eventName, page = 1, limit = 100 }) => {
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
                text: 'אין לך הרשאה לצפות ברשימת המשתתפים של האירוע',
              },
            ],
          };
        }

        const tenantFilter: Record<string, any> = {};
        if (authContext.user.role !== UserRole.SuperAdmin) {
          if (!authContext.tenantId || !mongoose.Types.ObjectId.isValid(authContext.tenantId)) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: 'המשתמש אינו משויך לארגון תקין',
                },
              ],
            };
          }
          tenantFilter.tenantId = new mongoose.Types.ObjectId(authContext.tenantId);
        } else if (authContext.tenantId && mongoose.Types.ObjectId.isValid(authContext.tenantId)) {
          tenantFilter.tenantId = new mongoose.Types.ObjectId(authContext.tenantId);
        }

        let targetEvent: any = null;

        if (eventId) {
          if (!mongoose.Types.ObjectId.isValid(eventId)) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'מזהה האירוע אינו תקין' }],
            };
          }
          targetEvent = await EventModel.findOne({ _id: eventId, ...tenantFilter }).lean();
          if (!targetEvent) {
            return {
              isError: true,
              content: [{ type: 'text', text: 'אירוע לא נמצא' }],
            };
          }
        } else if (eventName) {
          const escaped = escapeRegex(eventName);
          const matchingEvents = await EventModel.find({
            ...tenantFilter,
            name: { $regex: escaped, $options: 'i' },
          })
            .sort({ date: -1 })
            .limit(10)
            .lean();

          if (matchingEvents.length === 0) {
            const recentEvents = await EventModel.find({ ...tenantFilter })
              .sort({ date: -1 })
              .limit(10)
              .lean();

            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      message: `לא נמצא אירוע התואם לשם "${eventName}"`,
                      availableEvents: recentEvents.map(formatEventSummary),
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          if (matchingEvents.length > 1) {
            const exactMatches = matchingEvents.filter(
              (ev) => ev.name.toLowerCase() === eventName.toLowerCase()
            );
            if (exactMatches.length === 1) {
              targetEvent = exactMatches[0];
            } else {
              return {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify(
                      {
                        message: `נמצאו ${matchingEvents.length} אירועים התואמים לחיפוש "${eventName}". נא לקרוא שוב לכלי עם eventId המדויק:`,
                        matchingEvents: matchingEvents.map(formatEventSummary),
                      },
                      null,
                      2
                    ),
                  },
                ],
              };
            }
          } else {
            targetEvent = matchingEvents[0];
          }
        } else {
          const recentEvents = await EventModel.find({ ...tenantFilter })
            .sort({ date: -1 })
            .limit(20)
            .lean();

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    message:
                      'יש לציין eventId או eventName כדי לקבל את רשימת המגיעים. להלן האירועים האחרונים במערכת:',
                    events: recentEvents.map(formatEventSummary),
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const safePage = Math.max(1, page);
        const safeLimit = Math.min(200, Math.max(1, limit));
        const skip = (safePage - 1) * safeLimit;

        const entryFilter: Record<string, any> = {
          eventId: targetEvent._id,
          ...(targetEvent.tenantId ? { tenantId: targetEvent.tenantId } : tenantFilter),
        };

        const [entries, totalAttendees] = await Promise.all([
          EntryModel.find(entryFilter)
            .populate('participantId', 'name family phone city groupType isApproved')
            .populate('scannerId', 'name username')
            .sort({ entryTime: 1 })
            .skip(skip)
            .limit(safeLimit)
            .lean(),
          EntryModel.countDocuments(entryFilter),
        ]);

        const hiddenFields = tenantContext?.hiddenFields ?? new Set<string>();
        const hidePhone = isFieldHidden('Participant', 'phone', hiddenFields);
        const hideCity = isFieldHidden('Participant', 'city', hiddenFields);
        const groupLabelMap = new Map<string, string>();
        for (const gt of tenantContext?.groupTypes || []) {
          groupLabelMap.set(gt.key.toLowerCase(), gt.label);
          groupLabelMap.set(gt.label.trim().toLowerCase(), gt.label);
        }

        const attendees = entries.map((entry: any) => {
          const participant = entry.participantId as any;
          const scanner = entry.scannerId as any;
          const rawGroupType = participant?.groupType ?? null;
          const groupTypeLabel = rawGroupType
            ? groupLabelMap.get(String(rawGroupType).trim().toLowerCase()) ||
              rawGroupType
            : null;
          return {
            entryId: entry._id.toString(),
            participantId: participant?._id?.toString() || null,
            fullName: participant
              ? `${participant.name} ${participant.family}`.trim()
              : `${tenantContext?.terminology.Participant.singular || 'משתתף'} לא זמין`,
            name: participant?.name ?? null,
            family: participant?.family ?? null,
            ...(hidePhone ? {} : { phone: participant?.phone ?? null }),
            ...(hideCity ? {} : { city: participant?.city ?? null }),
            groupType: rawGroupType,
            ...(groupTypeLabel ? { groupTypeLabel } : {}),
            entryTime: entry.entryTime
              ? new Date(entry.entryTime).toISOString()
              : null,
            method: entry.method,
            scannerName: scanner?.name || scanner?.username || null,
          };
        });

        const totalPages = totalAttendees === 0 ? 0 : Math.ceil(totalAttendees / safeLimit);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  event: formatEventSummary(targetEvent),
                  summary: {
                    totalAttendees,
                    returnedCount: attendees.length,
                    page: safePage,
                    limit: safeLimit,
                    totalPages,
                  },
                  attendees,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        console.error('MCP get_event_attendees error:', error);
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'שגיאה בשרת בעת שליפת המשתתפים שהגיעו לאירוע',
            },
          ],
        };
      }
    }
  );
};
