import request from 'supertest';
import app from '../../index';
import { UserModel } from '../../models/User';
import { ParticipantModel } from '../../models/Participant';
import { EventModel } from '../../models/Event';
import { EntryModel } from '../../models/Entry';
import { TenantModel } from '../../models/Tenant';
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAuthTokenModel,
  generateOAuthSecret,
  hashOAuthValue,
} from '../../models/OAuth';
import { clearTenantContextCache } from '../../mcp/ontology/contextLoader';
import { McpScope, UserRole } from '../../types';

const mcpRequest = (mcpToken: string, body: Record<string, any>) =>
  request(app)
    .post('/mcp')
    .set('Authorization', `Bearer ${mcpToken}`)
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .send(body);

const createOAuthToken = async (
  userId: any,
  options: {
    tenantId?: any;
    scopes?: McpScope[];
  } = {}
) => {
  const rawAccessToken = generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32);
  const rawRefreshToken = generateOAuthSecret(OAUTH_REFRESH_TOKEN_PREFIX, 32);

  await OAuthTokenModel.create({
    userId,
    tenantId: options.tenantId ?? null,
    clientId: 'teb_client_ontology_test',
    clientName: 'Ontology MCP Test Client',
    accessTokenHash: hashOAuthValue(rawAccessToken),
    refreshTokenHash: hashOAuthValue(rawRefreshToken),
    scopes: options.scopes ?? ['read'],
    accessExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    refreshExpiresAt: null,
    revokedAt: null,
  });

  return rawAccessToken;
};

describe('MCP Ontology Layer — Multi-Tenant Semantic Tools E2E', () => {
  let tenantA: any;
  let tenantB: any;
  let tokenA: string;
  let tokenB: string;
  let donorEvent: any;
  let volunteerEvent: any;
  let donor1: any;
  let donor2: any;
  let volunteer1: any;

  beforeEach(async () => {
    clearTenantContextCache();
    await OAuthTokenModel.deleteMany({});
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});
    await TenantModel.deleteMany({});

    // Tenant A: Donors organization (hides phone, custom policies)
    tenantA = await TenantModel.create({
      slug: 'donors-foundation',
      name: 'קרן התורמים',
      groupTypes: [
        { key: 'vip', label: 'תורם VIP', isActive: true },
        { key: 'regular', label: 'תורם רגיל', isActive: true },
      ],
      categories: [
        {
          key: 'gala',
          display_name: 'ערב התרמה',
          description: 'אירועי גאלה והוקרה',
          is_active: true,
        },
      ],
      settings: {
        requireParticipantApproval: true,
        allowManualEntry: false,
      },
      ontology: {
        terminology: {
          Participant: { singular: 'תורם', plural: 'תורמים' },
          Entry: { singular: 'כניסת תורם', plural: 'כניסות תורמים' },
          Event: { singular: 'ערב התרמה', plural: 'ערבי התרמה' },
        },
        fieldLabels: {
          groupType: 'דרגת תורם',
        },
        hiddenFields: ['phone'],
        policies: ['תורמי VIP רשאים להיכנס החל מהשעה 18:00 דרך כניסת האח"מים.'],
      },
      isActive: true,
    });

    // Tenant B: Volunteers organization
    tenantB = await TenantModel.create({
      slug: 'volunteers-hub',
      name: 'מערך המתנדבים',
      groupTypes: [
        { key: 'lead', label: 'ראש צוות', isActive: true },
        { key: 'member', label: 'מתנדב פעיל', isActive: true },
      ],
      categories: [
        {
          key: 'shift',
          display_name: 'משמרת שטח',
          description: 'משמרות חלוקה וליווי',
          is_active: true,
        },
      ],
      settings: {
        requireParticipantApproval: false,
        allowManualEntry: true,
      },
      ontology: {
        terminology: {
          Participant: { singular: 'מתנדב', plural: 'מתנדבים' },
          Entry: { singular: 'התייצבות', plural: 'התייצבויות' },
          Event: { singular: 'משמרת', plural: 'משמרות' },
        },
        policies: ['מתנדבים נדרשים להגיע 15 דקות לפני תחילת המשמרת.'],
      },
      isActive: true,
    });

    const userA = await UserModel.create({
      tenantId: tenantA._id,
      username: 'admin_a',
      password: 'password123',
      name: 'עמדת VIP',
      role: UserRole.Admin,
      isActive: true,
    });

    const userB = await UserModel.create({
      tenantId: tenantB._id,
      username: 'admin_b',
      password: 'password123',
      name: 'עמדת מתנדבים',
      role: UserRole.Admin,
      isActive: true,
    });

    tokenA = await createOAuthToken(userA._id, { tenantId: tenantA._id, scopes: ['read'] });
    tokenB = await createOAuthToken(userB._id, { tenantId: tenantB._id, scopes: ['read'] });

    donorEvent = await EventModel.create({
      tenantId: tenantA._id,
      name: 'ערב גאלה שנתי',
      date: new Date('2026-10-01T18:00:00Z'),
      category: 'gala',
      isActive: true,
    });

    volunteerEvent = await EventModel.create({
      tenantId: tenantB._id,
      name: 'משמרת בוקר מרכז',
      date: new Date('2026-10-02T07:00:00Z'),
      category: 'shift',
      isActive: true,
    });

    donor1 = await ParticipantModel.create({
      tenantId: tenantA._id,
      name: 'דוד',
      family: 'כהן',
      phone: '0501111111',
      city: 'ירושלים',
      groupType: 'vip',
      isApproved: true,
      barcode: 'DONOR-BC-1',
    });

    donor2 = await ParticipantModel.create({
      tenantId: tenantA._id,
      name: 'משה',
      family: 'לוי',
      phone: '0502222222',
      city: 'תל אביב',
      groupType: 'regular',
      isApproved: true,
      barcode: 'DONOR-BC-2',
    });

    volunteer1 = await ParticipantModel.create({
      tenantId: tenantB._id,
      name: 'נועה',
      family: 'ישראלי',
      phone: '0523333333',
      city: 'חיפה',
      groupType: 'lead',
      isApproved: true,
      barcode: 'VOL-BC-1',
    });

    // Donor 1 enters first, Donor 2 enters second
    await EntryModel.create({
      tenantId: tenantA._id,
      participantId: donor1._id,
      eventId: donorEvent._id,
      scannerId: userA._id,
      method: 'barcode',
      entryTime: new Date('2026-10-01T18:02:00Z'),
    });

    await EntryModel.create({
      tenantId: tenantA._id,
      participantId: donor2._id,
      eventId: donorEvent._id,
      scannerId: userA._id,
      method: 'manual',
      entryTime: new Date('2026-10-01T18:15:00Z'),
    });

    // Volunteer enters Tenant B event
    await EntryModel.create({
      tenantId: tenantB._id,
      participantId: volunteer1._id,
      eventId: volunteerEvent._id,
      scannerId: userB._id,
      method: 'barcode',
      entryTime: new Date('2026-10-02T06:50:00Z'),
    });
  });

  it('injects tenant-specific terminology and hides hiddenFields in tools/list per tenant', async () => {
    const listA = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    });
    const listB = await mcpRequest(tokenB, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });

    expect(listA.statusCode).toBe(200);
    expect(listB.statusCode).toBe(200);

    const queryToolA = listA.body.result.tools.find(
      (t: any) => t.name === 'query_entities'
    );
    const queryToolB = listB.body.result.tools.find(
      (t: any) => t.name === 'query_entities'
    );

    expect(queryToolA.description).toContain('קרן התורמים');
    expect(queryToolA.description).toContain('תורמים');
    expect(queryToolA.description).not.toContain('מתנדבים');
    expect(queryToolA.description).not.toContain('participantPhone');
    expect(queryToolA.inputSchema.properties).not.toHaveProperty('tenantId');

    expect(queryToolB.description).toContain('מערך המתנדבים');
    expect(queryToolB.description).toContain('מתנדבים');
    expect(queryToolB.description).not.toContain('תורמים');
    expect(queryToolB.description).toContain('participantPhone');

    const attendeesToolA = listA.body.result.tools.find(
      (t: any) => t.name === 'get_event_attendees'
    );
    expect(attendeesToolA.title).toBe('תורמים שהגיעו לערב התרמה');
  });

  it('returns isolated terminology, policies, groupTypes, and BDT schema via get_tenant_context', async () => {
    const resA = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'get_tenant_context', arguments: {} },
    });

    expect(resA.statusCode).toBe(200);
    expect(resA.body.result.isError).toBeFalsy();
    const ctxA = JSON.parse(resA.body.result.content[0].text);

    expect(ctxA.tenant.name).toBe('קרן התורמים');
    expect(ctxA.terminology.Participant.plural).toBe('תורמים');
    expect(ctxA.policies).toContain(
      'תורמי VIP רשאים להיכנס החל מהשעה 18:00 דרך כניסת האח"מים.'
    );
    expect(ctxA.policies.some((p: string) => p.includes('מתנדבים'))).toBe(false);
    expect(ctxA.groupTypes).toEqual([
      { key: 'vip', label: 'תורם VIP' },
      { key: 'regular', label: 'תורם רגיל' },
    ]);

    const resB = await mcpRequest(tokenB, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'get_tenant_context', arguments: {} },
    });
    const ctxB = JSON.parse(resB.body.result.content[0].text);
    expect(ctxB.tenant.name).toBe('מערך המתנדבים');
    expect(ctxB.terminology.Participant.plural).toBe('מתנדבים');
    expect(ctxB.policies).toContain(
      'מתנדבים נדרשים להגיע 15 דקות לפני תחילת המשמרת.'
    );
  });

  it('answers "who was the first donor to enter" via query_entities on Entry with normalized BDTs only', async () => {
    const res = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: {
          entity: 'Entry',
          filters: [{ bdt: 'eventName', op: 'contains', value: 'גאלה' }],
          sort: { bdt: 'entryTime', direction: 'asc' },
          limit: 1,
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.result.isError).toBeFalsy();

    const payload = JSON.parse(res.body.result.content[0].text);
    expect(payload.entity).toBe('Entry');
    expect(payload.entityLabel).toEqual({
      singular: 'כניסת תורם',
      plural: 'כניסות תורמים',
    });
    expect(payload.summary.totalCount).toBe(2);
    expect(payload.summary.returnedCount).toBe(1);
    expect(payload.items).toHaveLength(1);

    const first = payload.items[0];
    expect(first.participantFullName).toBe('דוד כהן');
    expect(first.participantGroupType).toBe('vip');
    expect(first.participantGroupTypeLabel).toBe('תורם VIP');
    expect(first.eventName).toBe('ערב גאלה שנתי');
    expect(first.eventCategoryLabel).toBe('ערב התרמה');
    expect(first.scanMethod).toBe('barcode');
    expect(first.scannerName).toBe('עמדת VIP');
    // Hidden & internal fields must never leak
    expect(first).not.toHaveProperty('participantPhone');
    expect(first).not.toHaveProperty('barcode');
    expect(first).not.toHaveProperty('tenantId');
    expect(first).not.toHaveProperty('_id');
  });

  it('supports countOnly, groupBy, date ranges, and fullName filtering across entities', async () => {
    // 1. groupBy on Entry by participantGroupType
    const groupRes = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 30,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: {
          entity: 'Entry',
          groupBy: 'participantGroupType',
        },
      },
    });
    const groupPayload = JSON.parse(groupRes.body.result.content[0].text);
    expect(groupPayload.summary.totalCount).toBe(2);
    expect(groupPayload.groups).toEqual(
      expect.arrayContaining([
        { value: 'vip', label: 'תורם VIP', count: 1 },
        { value: 'regular', label: 'תורם רגיל', count: 1 },
      ])
    );

    // 2. countOnly with date range on Entry
    const countRes = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: {
          entity: 'Entry',
          filters: [
            { bdt: 'entryTime', op: 'gte', value: '2026-10-01T18:10:00Z' },
          ],
          countOnly: true,
        },
      },
    });
    const countPayload = JSON.parse(countRes.body.result.content[0].text);
    expect(countPayload.summary.totalCount).toBe(1);
    expect(countPayload.items).toBeUndefined();

    // 3. Participant fullName multi-word search + groupType Hebrew label filter
    const partRes = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: {
          entity: 'Participant',
          filters: [
            { bdt: 'fullName', op: 'contains', value: 'דוד כהן' },
            { bdt: 'groupType', op: 'eq', value: 'תורם VIP' },
          ],
        },
      },
    });
    const partPayload = JSON.parse(partRes.body.result.content[0].text);
    expect(partPayload.summary.totalCount).toBe(1);
    expect(partPayload.items[0].fullName).toBe('דוד כהן');
    expect(partPayload.items[0]).not.toHaveProperty('phone');
  });

  it('enforces strict multi-tenant isolation even when querying by another tenant record ID', async () => {
    // Tenant A tries to fetch Tenant B's participant by exact ID
    const crossParticipantRes = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 40,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: {
          entity: 'Participant',
          filters: [{ bdt: 'id', op: 'eq', value: volunteer1._id.toString() }],
        },
      },
    });
    const crossParticipantPayload = JSON.parse(
      crossParticipantRes.body.result.content[0].text
    );
    expect(crossParticipantPayload.summary.totalCount).toBe(0);
    expect(crossParticipantPayload.items).toEqual([]);

    // Tenant A tries to fetch Tenant B's event by exact ID
    const crossEventRes = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: {
          entity: 'Event',
          filters: [{ bdt: 'id', op: 'eq', value: volunteerEvent._id.toString() }],
        },
      },
    });
    const crossEventPayload = JSON.parse(
      crossEventRes.body.result.content[0].text
    );
    expect(crossEventPayload.summary.totalCount).toBe(0);
    expect(crossEventPayload.items).toEqual([]);

    // Tenant A hides phone even in get_event_attendees
    const attendeesRes = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: {
        name: 'get_event_attendees',
        arguments: { eventId: donorEvent._id.toString() },
      },
    });
    const attendeesPayload = JSON.parse(
      attendeesRes.body.result.content[0].text
    );
    expect(attendeesPayload.attendees[0]).not.toHaveProperty('phone');
    expect(attendeesPayload.attendees[0].groupTypeLabel).toBe('תורם VIP');
  });

  it('blocks hidden fields and safely rejects SuperAdmin tokens without a bound tenantId', async () => {
    // Filtering by hidden field returns clean MCP error
    const hiddenRes = await mcpRequest(tokenA, {
      jsonrpc: '2.0',
      id: 50,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: {
          entity: 'Participant',
          filters: [{ bdt: 'phone', op: 'contains', value: '050' }],
        },
      },
    });
    expect(hiddenRes.statusCode).toBe(200);
    expect(hiddenRes.body.result.isError).toBe(true);
    expect(hiddenRes.body.result.content[0].text).toContain('אינו זמין');

    // SuperAdmin without bound tenantId cannot run cross-tenant semantic queries
    const superAdmin = await UserModel.create({
      tenantId: null,
      username: 'global_superadmin',
      password: 'password123',
      name: 'סופר אדמין',
      role: UserRole.SuperAdmin,
      isActive: true,
    });
    const unboundToken = await createOAuthToken(superAdmin._id, {
      tenantId: null,
      scopes: ['read'],
    });

    const unboundQueryRes = await mcpRequest(unboundToken, {
      jsonrpc: '2.0',
      id: 51,
      method: 'tools/call',
      params: {
        name: 'query_entities',
        arguments: { entity: 'Participant' },
      },
    });
    expect(unboundQueryRes.statusCode).toBe(200);
    expect(unboundQueryRes.body.result.isError).toBe(true);
    expect(unboundQueryRes.body.result.content[0].text).toContain('tenantId');

    const unboundCtxRes = await mcpRequest(unboundToken, {
      jsonrpc: '2.0',
      id: 52,
      method: 'tools/call',
      params: {
        name: 'get_tenant_context',
        arguments: {},
      },
    });
    expect(unboundCtxRes.statusCode).toBe(200);
    expect(unboundCtxRes.body.result.isError).toBe(true);
    expect(unboundCtxRes.body.result.content[0].text).toContain('tenantId');
  });
});
