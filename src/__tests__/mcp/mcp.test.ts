import request from 'supertest';
import app from '../../index';
import { UserModel } from '../../models/User';
import { ParticipantModel } from '../../models/Participant';
import { EventModel } from '../../models/Event';
import { EntryModel } from '../../models/Entry';
import { TenantModel } from '../../models/Tenant';
import { createTestTenant } from '../helpers/tenantHelper';
import { clearTenantContextCache } from '../../mcp/ontology/contextLoader';
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAuthTokenModel,
  generateOAuthSecret,
  hashOAuthValue,
} from '../../models/OAuth';
import { GroupType, McpScope, UserRole } from '../../types';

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
    scopes?: McpScope[];
    accessExpiresAt?: Date;
    refreshExpiresAt?: Date | null;
    revokedAt?: Date | null;
  } = {}
) => {
  const rawAccessToken = generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32);
  const rawRefreshToken = generateOAuthSecret(OAUTH_REFRESH_TOKEN_PREFIX, 32);

  const tokenDoc = await OAuthTokenModel.create({
    userId,
    clientId: 'teb_client_test',
    clientName: 'Google Gemini Test',
    accessTokenHash: hashOAuthValue(rawAccessToken),
    refreshTokenHash: hashOAuthValue(rawRefreshToken),
    scopes: options.scopes ?? ['read'],
    accessExpiresAt:
      options.accessExpiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
    refreshExpiresAt:
      options.refreshExpiresAt !== undefined ? options.refreshExpiresAt : null,
    revokedAt: options.revokedAt ?? null,
  });

  return { rawAccessToken, rawRefreshToken, tokenDoc };
};

describe('MCP /mcp Endpoint & get_event_attendees Tool', () => {
  let scannerUser: any;
  let tenantId: any;

  beforeEach(async () => {
    clearTenantContextCache();
    await OAuthTokenModel.deleteMany({});
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});
    await TenantModel.deleteMany({});

    const tenant = await createTestTenant();
    tenantId = tenant._id;

    scannerUser = await UserModel.create({
      tenantId,
      username: 'mcpscanner',
      password: 'password123',
      name: 'סורק ראשי',
      role: UserRole.Scanner,
      isActive: true,
    });
  });

  describe('/mcp authentication & transport', () => {
    it('rejects requests without Authorization header with 401 and WWW-Authenticate', async () => {
      const res = await request(app)
        .post('/mcp')
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toContain('Bearer');
    });

    it('rejects non-OAuth bearer tokens (e.g. legacy PAT format)', async () => {
      const res = await mcpRequest('teb_mcp_' + 'a'.repeat(64), {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      });

      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toContain('Bearer');
    });

    it('rejects inactive user, expired accessExpiresAt, expired refreshExpiresAt, and revoked tokens', async () => {
      const { rawAccessToken, tokenDoc } = await createOAuthToken(scannerUser._id);

      // 1. Deactivate user -> rejected
      await UserModel.findByIdAndUpdate(scannerUser._id, { isActive: false });
      const inactiveRes = await mcpRequest(rawAccessToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      });
      expect(inactiveRes.statusCode).toBe(401);

      // 2. Re-activate user, expire accessExpiresAt -> rejected
      await UserModel.findByIdAndUpdate(scannerUser._id, { isActive: true });
      await OAuthTokenModel.findByIdAndUpdate(tokenDoc._id, {
        accessExpiresAt: new Date(Date.now() - 10_000),
      });
      const expiredAccessRes = await mcpRequest(rawAccessToken, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      });
      expect(expiredAccessRes.statusCode).toBe(401);

      // 3. Valid accessExpiresAt, expired refreshExpiresAt -> rejected
      await OAuthTokenModel.findByIdAndUpdate(tokenDoc._id, {
        accessExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
        refreshExpiresAt: new Date(Date.now() - 10_000),
      });
      const expiredRefreshRes = await mcpRequest(rawAccessToken, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
      });
      expect(expiredRefreshRes.statusCode).toBe(401);

      // 4. Remove expiration, revoke token -> rejected
      await OAuthTokenModel.findByIdAndUpdate(tokenDoc._id, {
        refreshExpiresAt: null,
        revokedAt: new Date(),
      });
      const revokedRes = await mcpRequest(rawAccessToken, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/list',
      });
      expect(revokedRes.statusCode).toBe(401);
    });

    it('returns 405 on GET /mcp and DELETE /mcp in stateless mode', async () => {
      const { rawAccessToken } = await createOAuthToken(scannerUser._id);

      const getRes = await request(app)
        .get('/mcp')
        .set('Authorization', `Bearer ${rawAccessToken}`);
      expect(getRes.statusCode).toBe(405);

      const delRes = await request(app)
        .delete('/mcp')
        .set('Authorization', `Bearer ${rawAccessToken}`);
      expect(delRes.statusCode).toBe(405);
    });
  });

  describe('/mcp protocol & get_event_attendees tool', () => {
    let scannerMcpToken: string;
    let event1: any;

    beforeEach(async () => {
      const created = await createOAuthToken(scannerUser._id, { scopes: ['read'] });
      scannerMcpToken = created.rawAccessToken;

      event1 = await EventModel.create({
        tenantId,
        name: 'התוועדות פתיחה',
        date: new Date('2026-09-20T18:00:00Z'),
        description: 'אירוע פתיחה מרכזי',
        isActive: true,
      });

      await EventModel.create({
        tenantId,
        name: 'שיעור בוקר',
        date: new Date('2026-09-21T08:00:00Z'),
        isActive: true,
      });

      const p1 = await ParticipantModel.create({
        tenantId,
        name: 'שרה',
        family: 'כהן',
        phone: '0501111111',
        city: 'ירושלים',
        groupType: GroupType.Women,
        isApproved: true,
        barcode: 'BC-101',
      });

      const p2 = await ParticipantModel.create({
        tenantId,
        name: 'רבקה',
        family: 'לוי',
        phone: '0502222222',
        city: 'צפת',
        groupType: GroupType.SeminarFullMonth,
        isApproved: true,
        barcode: 'BC-102',
      });

      await EntryModel.create({
        tenantId,
        participantId: p1._id,
        eventId: event1._id,
        scannerId: scannerUser._id,
        method: 'barcode',
        entryTime: new Date('2026-09-20T18:05:00Z'),
      });

      await EntryModel.create({
        tenantId,
        participantId: p2._id,
        eventId: event1._id,
        scannerId: scannerUser._id,
        method: 'manual',
        entryTime: new Date('2026-09-20T18:10:00Z'),
      });
    });

    it('initializes MCP and lists get_event_attendees for a scanner token', async () => {
      const initRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'jest-client', version: '1.0.0' },
        },
      });

      expect(initRes.statusCode).toBe(200);
      expect(initRes.body.result.serverInfo.name).toBe('tishrei-entry-mcp');

      const listRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      });

      expect(listRes.statusCode).toBe(200);
      const toolNames = listRes.body.result.tools.map((t: any) => t.name);
      expect(toolNames).toEqual([
        'get_tenant_context',
        'query_entities',
        'get_event_attendees',
      ]);
    });

    it('hides get_event_attendees when token does not have read scope', async () => {
      const { rawAccessToken: scanOnlyToken } = await createOAuthToken(scannerUser._id, {
        scopes: ['scan'],
      });

      const listRes = await mcpRequest(scanOnlyToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      });

      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.result.tools).toEqual([]);
    });

    it('returns all attendees for a specific event by eventId', async () => {
      const callRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_event_attendees',
          arguments: { eventId: event1._id.toString() },
        },
      });

      expect(callRes.statusCode).toBe(200);
      expect(callRes.body.result.isError).toBeFalsy();

      const payload = JSON.parse(callRes.body.result.content[0].text);
      expect(payload.event.name).toBe('התוועדות פתיחה');
      expect(payload.summary.totalAttendees).toBe(2);
      expect(payload.summary.returnedCount).toBe(2);
      expect(payload.attendees.map((a: any) => a.fullName)).toEqual([
        'שרה כהן',
        'רבקה לוי',
      ]);
      expect(payload.attendees[0].scannerName).toBe('סורק ראשי');
      expect(payload.attendees[0].phone).toBe('0501111111');
      expect(payload.attendees[0].barcode).toBeUndefined();
    });

    it('returns disambiguation list when multiple events match and error when none match', async () => {
      await EventModel.create({
        tenantId,
        name: 'התוועדות נעילה',
        date: new Date('2026-09-22T20:00:00Z'),
        isActive: true,
      });

      const multiRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'get_event_attendees',
          arguments: { eventName: 'התוועדות' },
        },
      });
      expect(multiRes.statusCode).toBe(200);
      expect(multiRes.body.result.isError).toBeFalsy();
      const multiPayload = JSON.parse(multiRes.body.result.content[0].text);
      expect(multiPayload.matchingEvents).toHaveLength(2);

      const noneRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'get_event_attendees',
          arguments: { eventName: 'אירוע שלא קיים כלל' },
        },
      });
      expect(noneRes.statusCode).toBe(200);
      expect(noneRes.body.result.isError).toBe(true);
      const nonePayload = JSON.parse(noneRes.body.result.content[0].text);
      expect(nonePayload.availableEvents.length).toBeGreaterThanOrEqual(2);
    });

    it('strips write scope on /mcp after user role is downgraded from Admin to Scanner', async () => {
      const adminUser = await UserModel.create({
        tenantId,
        username: 'mcpdowngrade',
        password: 'password123',
        name: 'מנהל זמני',
        role: UserRole.Admin,
        isActive: true,
      });
      const { rawAccessToken } = await createOAuthToken(adminUser._id, {
        scopes: ['write'],
      });

      // Downgrade Admin -> Scanner so effective scopes become []
      await UserModel.findByIdAndUpdate(adminUser._id, { role: UserRole.Scanner });

      const listRes = await mcpRequest(rawAccessToken, {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/list',
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.result.tools).toEqual([]);
    });

    it('finds event attendees by partial Hebrew eventName and supports pagination', async () => {
      const callRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'get_event_attendees',
          arguments: { eventName: 'התוועדות', page: 2, limit: 1 },
        },
      });

      expect(callRes.statusCode).toBe(200);
      const payload = JSON.parse(callRes.body.result.content[0].text);
      expect(payload.summary.totalAttendees).toBe(2);
      expect(payload.summary.returnedCount).toBe(1);
      expect(payload.summary.page).toBe(2);
      expect(payload.summary.totalPages).toBe(2);
      expect(payload.attendees[0].fullName).toBe('רבקה לוי');
    });

    it('lists available events when called without eventId or eventName', async () => {
      const callRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'get_event_attendees',
          arguments: {},
        },
      });

      expect(callRes.statusCode).toBe(200);
      const payload = JSON.parse(callRes.body.result.content[0].text);
      expect(payload.events).toHaveLength(2);
      expect(payload.events.map((e: any) => e.name)).toContain('התוועדות פתיחה');
      expect(payload.events.map((e: any) => e.name)).toContain('שיעור בוקר');
    });

    it('returns an MCP error for an invalid eventId', async () => {
      const callRes = await mcpRequest(scannerMcpToken, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'get_event_attendees',
          arguments: { eventId: 'not-a-valid-id' },
        },
      });

      expect(callRes.statusCode).toBe(200);
      expect(callRes.body.result.isError).toBe(true);
      expect(callRes.body.result.content[0].text).toContain('מזהה האירוע אינו תקין');
    });
  });
});
