import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../index';
import { UserModel } from '../../models/User';
import { ParticipantModel } from '../../models/Participant';
import { EventModel } from '../../models/Event';
import { EntryModel } from '../../models/Entry';
import { McpTokenModel, MCP_TOKEN_PREFIX } from '../../models/McpToken';
import { GroupType, UserRole } from '../../types';

const signJwt = (user: any): string =>
  jwt.sign(
    { userId: user._id, role: user.role },
    process.env.JWT_SECRET || 'test-secret',
    { expiresIn: '1h' } as any
  );

const mcpRequest = (mcpToken: string, body: Record<string, any>) =>
  request(app)
    .post('/mcp')
    .set('Authorization', `Bearer ${mcpToken}`)
    .set('Accept', 'application/json, text/event-stream')
    .set('Content-Type', 'application/json')
    .send(body);

describe('MCP Token Management & /mcp Endpoint', () => {
  let adminUser: any;
  let scannerUser: any;
  let secondScanner: any;
  let adminJwt: string;
  let scannerJwt: string;
  let secondScannerJwt: string;

  beforeEach(async () => {
    await McpTokenModel.deleteMany({});
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});

    adminUser = await UserModel.create({
      username: 'mcpadmin',
      password: 'password123',
      name: 'מנהל מערכת',
      role: UserRole.Admin,
      isActive: true,
    });

    scannerUser = await UserModel.create({
      username: 'mcpscanner',
      password: 'password123',
      name: 'סורק ראשי',
      role: UserRole.Scanner,
      isActive: true,
    });

    secondScanner = await UserModel.create({
      username: 'mcpscanner2',
      password: 'password123',
      name: 'סורק שני',
      role: UserRole.Scanner,
      isActive: true,
    });

    adminJwt = signJwt(adminUser);
    scannerJwt = signJwt(scannerUser);
    secondScannerJwt = signJwt(secondScanner);
  });

  describe('/api/mcp-tokens', () => {
    it('allows a scanner to create a non-expiring read token and returns ready-to-use JSON config', async () => {
      const res = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Cursor Scanner' });

      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.token).toMatch(new RegExp(`^${MCP_TOKEN_PREFIX}[a-f0-9]{64}$`));
      expect(res.body.data.tokenInfo.name).toBe('Cursor Scanner');
      expect(res.body.data.tokenInfo.scopes).toEqual(['read']);
      expect(res.body.data.tokenInfo.expiresAt).toBeNull();
      expect(res.body.data.tokenInfo.revokedAt).toBeNull();
      expect(res.body.data.mcpConfig.mcpServers['tishrei-entry'].headers.Authorization).toBe(
        `Bearer ${res.body.data.token}`
      );

      // Verify raw token is NOT stored in DB, only SHA-256 hash
      const storedDoc = await McpTokenModel.findById(res.body.data.tokenInfo._id).select(
        '+tokenHash'
      );
      expect(storedDoc).not.toBeNull();
      expect(storedDoc!.tokenHash).not.toBe(res.body.data.token);
      expect(storedDoc!.tokenHash).toHaveLength(64);
    });

    it('prevents a scanner from requesting write scope', async () => {
      const res = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Forbidden Token', scopes: ['read', 'write'] });

      expect(res.statusCode).toBe(403);
      expect(res.body.success).toBe(false);
    });

    it('allows an admin to create a token with write scope and optional expiration', async () => {
      const res = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${adminJwt}`)
        .send({ name: 'Admin Agent', scopes: ['read', 'write'], expiresInDays: 30 });

      expect(res.statusCode).toBe(201);
      expect(res.body.data.tokenInfo.scopes).toEqual(['read', 'write']);
      expect(res.body.data.tokenInfo.expiresAt).not.toBeNull();
    });

    it('lists only active user tokens without exposing tokenHash', async () => {
      await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Scanner Token 1' });

      await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${adminJwt}`)
        .send({ name: 'Admin Token 1' });

      const listRes = await request(app)
        .get('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`);

      expect(listRes.statusCode).toBe(200);
      expect(listRes.body.data).toHaveLength(1);
      expect(listRes.body.data[0].name).toBe('Scanner Token 1');
      expect(listRes.body.data[0].tokenHash).toBeUndefined();
    });

    it('allows owner or admin to revoke a token, but blocks another scanner', async () => {
      const createRes = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Revocable Token' });

      const tokenId = createRes.body.data.tokenInfo._id;

      // Another scanner cannot revoke it
      const forbiddenRes = await request(app)
        .delete(`/api/mcp-tokens/${tokenId}`)
        .set('Authorization', `Bearer ${secondScannerJwt}`);
      expect(forbiddenRes.statusCode).toBe(403);

      // Owner can revoke it
      const revokeRes = await request(app)
        .delete(`/api/mcp-tokens/${tokenId}`)
        .set('Authorization', `Bearer ${scannerJwt}`);
      expect(revokeRes.statusCode).toBe(200);
      expect(revokeRes.body.data.revokedAt).not.toBeNull();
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

    it('rejects revoked, expired, and inactive-user tokens', async () => {
      const createRes = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Lifecycle Token' });

      const rawToken = createRes.body.data.token;
      const tokenId = createRes.body.data.tokenInfo._id;

      // 1. Deactivate user -> rejected
      await UserModel.findByIdAndUpdate(scannerUser._id, { isActive: false });
      const inactiveRes = await mcpRequest(rawToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      });
      expect(inactiveRes.statusCode).toBe(401);

      // Re-activate user, expire token -> rejected
      await UserModel.findByIdAndUpdate(scannerUser._id, { isActive: true });
      await McpTokenModel.findByIdAndUpdate(tokenId, {
        expiresAt: new Date(Date.now() - 10_000),
      });
      const expiredRes = await mcpRequest(rawToken, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      });
      expect(expiredRes.statusCode).toBe(401);

      // Remove expiration, revoke token -> rejected
      await McpTokenModel.findByIdAndUpdate(tokenId, {
        expiresAt: null,
        revokedAt: new Date(),
      });
      const revokedRes = await mcpRequest(rawToken, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
      });
      expect(revokedRes.statusCode).toBe(401);
    });

    it('returns 405 on GET /mcp and DELETE /mcp in stateless mode', async () => {
      const createRes = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Scanner Token' });
      const rawToken = createRes.body.data.token;

      const getRes = await request(app)
        .get('/mcp')
        .set('Authorization', `Bearer ${rawToken}`);
      expect(getRes.statusCode).toBe(405);

      const delRes = await request(app)
        .delete('/mcp')
        .set('Authorization', `Bearer ${rawToken}`);
      expect(delRes.statusCode).toBe(405);
    });
  });

  describe('/mcp protocol & get_event_attendees tool', () => {
    let scannerMcpToken: string;
    let event1: any;
    let event2: any;

    beforeEach(async () => {
      const createRes = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Scanner MCP Agent' });
      scannerMcpToken = createRes.body.data.token;

      event1 = await EventModel.create({
        name: 'התוועדות פתיחה',
        date: new Date('2026-09-20T18:00:00Z'),
        description: 'אירוע פתיחה מרכזי',
        isActive: true,
      });

      event2 = await EventModel.create({
        name: 'שיעור בוקר',
        date: new Date('2026-09-21T08:00:00Z'),
        isActive: true,
      });

      const p1 = await ParticipantModel.create({
        name: 'שרה',
        family: 'כהן',
        phone: '0501111111',
        city: 'ירושלים',
        groupType: GroupType.Women,
        isApproved: true,
        barcode: 'BC-101',
      });

      const p2 = await ParticipantModel.create({
        name: 'רבקה',
        family: 'לוי',
        phone: '0502222222',
        city: 'צפת',
        groupType: GroupType.SeminarFullMonth,
        isApproved: true,
        barcode: 'BC-102',
      });

      await EntryModel.create({
        participantId: p1._id,
        eventId: event1._id,
        scannerId: scannerUser._id,
        method: 'barcode',
        entryTime: new Date('2026-09-20T18:05:00Z'),
      });

      await EntryModel.create({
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
      expect(toolNames).toEqual(['get_event_attendees']);
    });

    it('hides get_event_attendees when token does not have read scope', async () => {
      const scanOnlyRes = await request(app)
        .post('/api/mcp-tokens')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ name: 'Scan Only Token', scopes: ['scan'] });

      const listRes = await mcpRequest(scanOnlyRes.body.data.token, {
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
