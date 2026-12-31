import crypto from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../index';
import { TenantModel } from '../../models/Tenant';
import { UserModel } from '../../models/User';
import { EventModel } from '../../models/Event';
import { ParticipantModel } from '../../models/Participant';
import { EntryModel } from '../../models/Entry';
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAuthAuthCodeModel,
  OAuthAuthRequestModel,
  OAuthClientModel,
  OAuthTokenModel,
  generateOAuthSecret,
  hashOAuthValue,
} from '../../models/OAuth';
import { ensureMultiTenantMigration } from '../../scripts/migrateToMultiTenant';
import { UserRole } from '../../types';

const signJwt = (user: any) =>
  jwt.sign(
    {
      userId: user._id,
      role: user.role,
      tenantId: user.tenantId ? user.tenantId.toString() : null,
    },
    process.env.JWT_SECRET || 'test-secret',
    { expiresIn: '1h' } as any
  );

describe('Multi-Tenant Isolation & Tenant Management', () => {
  let superAdmin: any;
  let superAdminToken: string;

  beforeEach(async () => {
    await OAuthTokenModel.deleteMany({});
    await OAuthAuthCodeModel.deleteMany({});
    await OAuthAuthRequestModel.deleteMany({});
    await OAuthClientModel.deleteMany({});
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});
    await TenantModel.deleteMany({});

    superAdmin = await UserModel.create({
      username: 'platform_superadmin',
      password: 'password123',
      name: 'Super Admin',
      role: UserRole.SuperAdmin,
      isActive: true,
    });
    superAdminToken = signJwt(superAdmin);
  });

  it('allows SuperAdmin to create two isolated tenants with initial admins and enforces strict cross-tenant isolation', async () => {
    // 1. Create Tenant A + Admin A
    const resA = await request(app)
      .post('/api/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: 'ארגון אלפא',
        slug: 'org-alpha',
        branding: { logoText: 'אלפא', primaryColor: 'blue' },
        groupTypes: [{ key: 'vip', label: 'VIP', isActive: true }],
        initialAdmin: {
          username: 'admin_a',
          password: 'password123',
          name: 'מנהל אלפא',
          email: 'admin_a@alpha.com',
        },
      });
    expect(resA.statusCode).toBe(201);
    const tenantA = resA.body.data.tenant;

    // 2. Create Tenant B + Admin B
    const resB = await request(app)
      .post('/api/tenants')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: 'ארגון בטא',
        slug: 'org-beta',
        branding: { logoText: 'בטא', primaryColor: 'green' },
        groupTypes: [{ key: 'member', label: 'חבר מועדון', isActive: true }],
        initialAdmin: {
          username: 'admin_b',
          password: 'password123',
          name: 'מנהל בטא',
          email: 'admin_b@beta.com',
        },
      });
    expect(resB.statusCode).toBe(201);
    const tenantB = resB.body.data.tenant;

    // 3. Both admins log in and receive their respective tenant objects
    const loginA = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin_a', password: 'password123' });
    expect(loginA.statusCode).toBe(200);
    expect(loginA.body.data.tenant.slug).toBe('org-alpha');
    const tokenA = loginA.body.data.token;

    const loginB = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin_b', password: 'password123' });
    expect(loginB.statusCode).toBe(200);
    expect(loginB.body.data.tenant.slug).toBe('org-beta');
    const tokenB = loginB.body.data.token;

    // 4. Both tenants can register a participant with the EXACT SAME phone number (no global collision!)
    const sharedPhone = '0509991111';
    const pARes = await request(app)
      .post('/api/participants')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'דני',
        family: 'כהן',
        phone: sharedPhone,
        groupType: 'VIP',
        isApproved: true,
      });
    expect(pARes.statusCode).toBe(201);
    const participantA = pARes.body.data;

    const pBRes = await request(app)
      .post('/api/participants')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        name: 'דני',
        family: 'כהן',
        phone: sharedPhone,
        groupType: 'חבר מועדון',
        isApproved: true,
      });
    expect(pBRes.statusCode).toBe(201);
    const participantB = pBRes.body.data;

    // 5. Each tenant creates an event
    const evARes = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ name: 'אירוע אלפא', date: new Date().toISOString(), isActive: true });
    expect(evARes.statusCode).toBe(201);
    const eventA = evARes.body.data;

    const evBRes = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ name: 'אירוע בטא', date: new Date().toISOString(), isActive: true });
    expect(evBRes.statusCode).toBe(201);
    const eventB = evBRes.body.data;

    // 6. Cross-tenant reads, edits, deletes, and forged X-Tenant-Id headers are blocked!
    const listEventsA = await request(app)
      .get('/api/events')
      .set('Authorization', `Bearer ${tokenA}`)
      // Admin A tries to spoof X-Tenant-Id pointing to Tenant B — MUST BE IGNORED
      .set('X-Tenant-Id', tenantB._id);
    expect(listEventsA.statusCode).toBe(200);
    expect(listEventsA.body.data.data).toHaveLength(1);
    expect(listEventsA.body.data.data[0].name).toBe('אירוע אלפא');

    const crossGetEvent = await request(app)
      .get(`/api/events/${eventB._id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(crossGetEvent.statusCode).toBe(404);

    const crossDeleteParticipant = await request(app)
      .delete(`/api/participants/${participantB._id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(crossDeleteParticipant.statusCode).toBe(404);

    // 7. Cross-tenant barcode scan (Tenant B barcode into Tenant A event) MUST fail with 404
    const crossScan = await request(app)
      .post('/api/entries/barcode')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ barcode: participantB.barcode, eventId: eventA._id });
    expect(crossScan.statusCode).toBe(404);

    // Same-tenant barcode scan succeeds
    const validScan = await request(app)
      .post('/api/entries/barcode')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ barcode: participantA.barcode, eventId: eventA._id });
    expect(validScan.statusCode).toBe(201);

    // 8. Statistics are isolated per tenant
    const statsB = await request(app)
      .get('/api/statistics/events')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(statsB.statusCode).toBe(200);
    expect(statsB.body).toHaveLength(1);
    expect(statsB.body[0].name).toBe('אירוע בטא');
    expect(statsB.body[0].totalEntered).toBe(0);

    // 9. MCP get_event_attendees is strictly isolated per tenant
    const rawMcpTokenB = generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32);
    const adminBUser = await UserModel.findOne({ username: 'admin_b' });
    await OAuthTokenModel.create({
      userId: adminBUser!._id,
      clientId: 'teb_client_mt_test',
      clientName: 'MT Test Client',
      accessTokenHash: hashOAuthValue(rawMcpTokenB),
      refreshTokenHash: hashOAuthValue(generateOAuthSecret(OAUTH_REFRESH_TOKEN_PREFIX, 32)),
      scopes: ['read'],
      accessExpiresAt: new Date(Date.now() + 3600_000),
      refreshExpiresAt: null,
      revokedAt: null,
    });

    const mcpCrossRes = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${rawMcpTokenB}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_event_attendees',
          arguments: { eventId: eventA._id },
        },
      });
    expect(mcpCrossRes.statusCode).toBe(200);
    expect(mcpCrossRes.body.result.isError).toBe(true);
    expect(mcpCrossRes.body.result.content[0].text).toContain('אירוע לא נמצא');

    // 10. SuperAdmin can switch context between Tenant A and Tenant B using X-Tenant-Id
    const superViewA = await request(app)
      .get('/api/events')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .set('X-Tenant-Id', tenantA._id);
    expect(superViewA.statusCode).toBe(200);
    expect(superViewA.body.data.data).toHaveLength(1);
    expect(superViewA.body.data.data[0].name).toBe('אירוע אלפא');

    const superViewB = await request(app)
      .get('/api/events')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .set('X-Tenant-Id', tenantB._id);
    expect(superViewB.statusCode).toBe(200);
    expect(superViewB.body.data.data).toHaveLength(1);
    expect(superViewB.body.data.data[0].name).toBe('אירוע בטא');

    // 11. Admin A can update Tenant A settings without affecting Tenant B
    const patchRes = await request(app)
      .patch('/api/tenants/current')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'ארגון אלפא מעודכן',
        branding: { logoText: 'אלפא החדש', primaryColor: 'teal' },
      });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.body.data.name).toBe('ארגון אלפא מעודכן');

    const getB = await request(app)
      .get('/api/tenants/current')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(getB.statusCode).toBe(200);
    expect(getB.body.data.name).toBe('ארגון בטא');

    // 12. Disabling Tenant B immediately blocks Admin B login and API access
    const toggleRes = await request(app)
      .patch(`/api/tenants/${tenantB._id}/toggle-status`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(toggleRes.statusCode).toBe(200);
    expect(toggleRes.body.data.isActive).toBe(false);

    const blockedApi = await request(app)
      .get('/api/events')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(blockedApi.statusCode).toBe(403);

    const blockedLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin_b', password: 'password123' });
    expect(blockedLogin.statusCode).toBe(403);
  }, 15000);

  it('migrates legacy records without tenantId idempotently via ensureMultiTenantMigration', async () => {
    // Insert raw legacy documents bypassing Mongoose required validation
    await UserModel.collection.insertOne({
      username: 'legacy_admin',
      password: 'hashedpassword',
      name: 'Legacy Admin',
      role: UserRole.Admin,
      isActive: true,
    });
    await ParticipantModel.collection.insertOne({
      name: 'Legacy',
      family: 'User',
      phone: '0501239999',
      barcode: 'LEGACY-BC-1',
      groupType: 'נשים',
      isApproved: true,
    });

    const defaultTenant = await ensureMultiTenantMigration();
    expect(defaultTenant.slug).toBe('achot-tishrei');

    const migratedUser = await UserModel.findOne({ username: 'legacy_admin' });
    expect(migratedUser?.tenantId?.toString()).toBe(defaultTenant._id.toString());

    const migratedParticipant = await ParticipantModel.findOne({ barcode: 'LEGACY-BC-1' });
    expect(migratedParticipant?.tenantId?.toString()).toBe(defaultTenant._id.toString());

    // Running migration a second time is safe and idempotent
    const secondRun = await ensureMultiTenantMigration();
    expect(secondRun._id.toString()).toBe(defaultTenant._id.toString());
  });

  it('enforces MCP OAuth tenant binding, inactive-tenant revocation, SuperAdmin tenant-scoping, and cross-tenant disconnect protection', async () => {
    const tenantA = await TenantModel.create({ slug: 'mcp-org-a', name: 'ארגון MCP א', isActive: true });
    const tenantB = await TenantModel.create({ slug: 'mcp-org-b', name: 'ארגון MCP ב', isActive: true });

    const adminA = await UserModel.create({
      tenantId: tenantA._id,
      username: 'mcp_admin_a',
      password: 'password123',
      name: 'Admin A',
      role: UserRole.Admin,
      isActive: true,
    });
    const scannerA = await UserModel.create({
      tenantId: tenantA._id,
      username: 'mcp_scanner_a',
      password: 'password123',
      name: 'Scanner A',
      role: UserRole.Scanner,
      isActive: true,
    });
    const adminB = await UserModel.create({
      tenantId: tenantB._id,
      username: 'mcp_admin_b',
      password: 'password123',
      name: 'Admin B',
      role: UserRole.Admin,
      isActive: true,
    });
    const scannerB = await UserModel.create({
      tenantId: tenantB._id,
      username: 'mcp_scanner_b',
      password: 'password123',
      name: 'Scanner B',
      role: UserRole.Scanner,
      isActive: true,
    });

    const eventA = await EventModel.create({
      tenantId: tenantA._id,
      name: 'אירוע MCP א',
      date: new Date(),
      isActive: true,
    });
    const eventB = await EventModel.create({
      tenantId: tenantB._id,
      name: 'אירוע MCP ב',
      date: new Date(),
      isActive: true,
    });

    const tokenA = signJwt(adminA);
    const tokenB = signJwt(adminB);

    // Register OAuth client
    const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/mt-mcp-test';
    const regRes = await request(app)
      .post('/oauth/register')
      .send({ client_name: 'Gemini MT', redirect_uris: [redirectUri] });
    expect(regRes.statusCode).toBe(201);
    const clientId = regRes.body.client_id;

    const runOAuthFlow = async (
      userJwt: string,
      extraDecisionBody: Record<string, any> = {}
    ) => {
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          scope: 'read',
        });
      const requestId = new URL(authRes.headers.location).searchParams.get('request_id')!;

      const detailsRes = await request(app)
        .get(`/oauth/authorize/details/${requestId}`)
        .set('Authorization', `Bearer ${userJwt}`);
      expect(detailsRes.statusCode).toBe(200);

      const decisionRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${userJwt}`)
        .send({ requestId, approved: true, scopes: ['read'], ...extraDecisionBody });
      expect(decisionRes.statusCode).toBe(200);

      const code = new URL(decisionRes.body.data.redirectUrl).searchParams.get('code')!;
      const tokRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: codeVerifier,
        });
      expect(tokRes.statusCode).toBe(200);
      return { detailsRes, tokRes };
    };

    // 1. Admin A tries to spoof tenantId=tenantB during consent -> MUST stay bound to Tenant A!
    const { detailsRes: detailsA, tokRes: mcpTokA } = await runOAuthFlow(tokenA, {
      tenantId: tenantB._id.toString(),
    });
    expect(detailsA.body.data.tenant._id).toBe(tenantA._id.toString());

    const connListA = await request(app)
      .get('/oauth/connections')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(connListA.statusCode).toBe(200);
    expect(connListA.body.data[0].tenant._id).toBe(tenantA._id.toString());

    // 2. SuperAdmin explicitly scopes an MCP connection to Tenant A ONLY
    const { detailsRes: detailsSuper, tokRes: superScopedTok } = await runOAuthFlow(
      superAdminToken,
      { tenantId: tenantA._id.toString() }
    );
    expect(detailsSuper.body.data.availableTenants).toHaveLength(2);

    const superScopedCallA = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${superScopedTok.body.access_token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_event_attendees', arguments: { eventId: eventA._id.toString() } },
      });
    expect(superScopedCallA.statusCode).toBe(200);
    expect(superScopedCallA.body.result.isError).toBeFalsy();

    // SuperAdmin's Tenant-A-scoped MCP token CANNOT access Tenant B's event!
    const superScopedCallB = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${superScopedTok.body.access_token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_event_attendees', arguments: { eventId: eventB._id.toString() } },
      });
    expect(superScopedCallB.statusCode).toBe(200);
    expect(superScopedCallB.body.result.isError).toBe(true);
    expect(superScopedCallB.body.result.content[0].text).toContain('אירוע לא נמצא');

    // 3. Cross-tenant connection revocation: Admin A CANNOT revoke Scanner B or Admin B, but CAN revoke Scanner A
    const connScannerA = await OAuthTokenModel.create({
      userId: scannerA._id,
      tenantId: tenantA._id,
      clientId,
      clientName: 'Scanner A App',
      accessTokenHash: hashOAuthValue(generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32)),
      refreshTokenHash: hashOAuthValue(generateOAuthSecret(OAUTH_REFRESH_TOKEN_PREFIX, 32)),
      scopes: ['read'],
      accessExpiresAt: new Date(Date.now() + 3600_000),
    });
    const connScannerB = await OAuthTokenModel.create({
      userId: scannerB._id,
      tenantId: tenantB._id,
      clientId,
      clientName: 'Scanner B App',
      accessTokenHash: hashOAuthValue(generateOAuthSecret(OAUTH_ACCESS_TOKEN_PREFIX, 32)),
      refreshTokenHash: hashOAuthValue(generateOAuthSecret(OAUTH_REFRESH_TOKEN_PREFIX, 32)),
      scopes: ['read'],
      accessExpiresAt: new Date(Date.now() + 3600_000),
    });

    const crossRevoke = await request(app)
      .delete(`/oauth/connections/${connScannerB._id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(crossRevoke.statusCode).toBe(403);

    const sameTenantRevoke = await request(app)
      .delete(`/oauth/connections/${connScannerA._id}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(sameTenantRevoke.statusCode).toBe(200);

    // 4. Disabling Tenant A immediately blocks existing MCP access token AND refresh token!
    await TenantModel.findByIdAndUpdate(tenantA._id, { isActive: false });

    const blockedMcp = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${mcpTokA.body.access_token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    expect(blockedMcp.statusCode).toBe(401);

    const blockedRefresh = await request(app)
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'refresh_token',
        refresh_token: mcpTokA.body.refresh_token,
        client_id: clientId,
      });
    expect(blockedRefresh.statusCode).toBe(400);
    expect(blockedRefresh.body.error).toBe('invalid_grant');

    // Tenant B still works cleanly
    const { tokRes: mcpTokB } = await runOAuthFlow(tokenB);
    const okMcpB = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${mcpTokB.body.access_token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
    expect(okMcpB.statusCode).toBe(200);
  });
});
