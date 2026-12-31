import crypto from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../index';
import { UserModel } from '../../models/User';
import { EventModel } from '../../models/Event';
import { ParticipantModel } from '../../models/Participant';
import { EntryModel } from '../../models/Entry';
import { TenantModel } from '../../models/Tenant';
import { createTestTenant } from '../helpers/tenantHelper';
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAuthAuthCodeModel,
  OAuthAuthRequestModel,
  OAuthClientModel,
  OAuthTokenModel,
} from '../../models/OAuth';
import { GroupType, UserRole } from '../../types';

const signJwt = (user: any): string =>
  jwt.sign(
    { userId: user._id, role: user.role },
    process.env.JWT_SECRET || 'test-secret',
    { expiresIn: '1h' } as any
  );

const createPkcePair = () => {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return { codeVerifier, codeChallenge };
};

describe('MCP OAuth 2.1 (Gemini / Claude / ChatGPT Connectors)', () => {
  let scannerUser: any;
  let scannerJwt: string;
  let testEvent: any;
  let tenantId: any;

  const geminiRedirectUri = 'https://oauth-redirect.googleusercontent.com/r/custom-mcp-test';
  const originalMcpPublicUrl = process.env.MCP_PUBLIC_URL;
  const originalOAuthIssuerUrl = process.env.OAUTH_ISSUER_URL;

  beforeEach(async () => {
    delete process.env.MCP_PUBLIC_URL;
    delete process.env.OAUTH_ISSUER_URL;
    await OAuthTokenModel.deleteMany({});
    await OAuthAuthCodeModel.deleteMany({});
    await OAuthAuthRequestModel.deleteMany({});
    await OAuthClientModel.deleteMany({});
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});
    await TenantModel.deleteMany({});

    const tenant = await createTestTenant();
    tenantId = tenant._id;

    scannerUser = await UserModel.create({
      tenantId,
      username: 'oauthscanner',
      password: 'password123',
      name: 'סורק גמיני',
      role: UserRole.Scanner,
      isActive: true,
    });
    scannerJwt = signJwt(scannerUser);

    testEvent = await EventModel.create({
      tenantId,
      name: 'התוועדות ראש השנה',
      date: new Date('2026-09-12T19:00:00Z'),
      isActive: true,
    });

    const participant = await ParticipantModel.create({
      tenantId,
      name: 'חיה',
      family: 'מושקא',
      phone: '0509998888',
      city: 'כפר חב"ד',
      groupType: GroupType.Women,
      isApproved: true,
      barcode: 'BC-OAUTH-1',
    });

    await EntryModel.create({
      tenantId,
      participantId: participant._id,
      eventId: testEvent._id,
      scannerId: scannerUser._id,
      method: 'barcode',
      entryTime: new Date('2026-09-12T19:15:00Z'),
    });
  });

  afterEach(() => {
    if (originalMcpPublicUrl === undefined) {
      delete process.env.MCP_PUBLIC_URL;
    } else {
      process.env.MCP_PUBLIC_URL = originalMcpPublicUrl;
    }
    if (originalOAuthIssuerUrl === undefined) {
      delete process.env.OAUTH_ISSUER_URL;
    } else {
      process.env.OAUTH_ISSUER_URL = originalOAuthIssuerUrl;
    }
  });

  describe('Discovery metadata & WWW-Authenticate', () => {
    it('returns RFC 9728 resource_metadata in 401 WWW-Authenticate on /mcp', async () => {
      const res = await request(app)
        .post('/mcp')
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toContain(
        '/.well-known/oauth-protected-resource'
      );
    });

    it('serves /.well-known/oauth-protected-resource and /.well-known/oauth-authorization-server', async () => {
      const prm = await request(app)
        .get('/.well-known/oauth-protected-resource')
        .set('Host', 'api.tishrei.test');
      expect(prm.statusCode).toBe(200);
      expect(prm.body.resource).toBe('http://api.tishrei.test/mcp');
      expect(prm.body.authorization_servers).toEqual(['http://api.tishrei.test']);
      expect(prm.body.bearer_methods_supported).toEqual(['header']);

      const prmPath = await request(app)
        .get('/.well-known/oauth-protected-resource/mcp')
        .set('Host', 'api.tishrei.test');
      expect(prmPath.statusCode).toBe(200);
      expect(prmPath.body.resource).toBe(prm.body.resource);

      const asm = await request(app)
        .get('/.well-known/oauth-authorization-server')
        .set('Host', 'api.tishrei.test');
      expect(asm.statusCode).toBe(200);
      expect(asm.body.authorization_endpoint).toBe('http://api.tishrei.test/oauth/authorize');
      expect(asm.body.token_endpoint).toBe('http://api.tishrei.test/oauth/token');
      expect(asm.body.registration_endpoint).toBe('http://api.tishrei.test/oauth/register');
      expect(asm.body.revocation_endpoint).toBe('http://api.tishrei.test/oauth/revoke');
      expect(asm.body.code_challenge_methods_supported).toEqual(['S256']);

      const oidc = await request(app)
        .get('/.well-known/openid-configuration')
        .set('Host', 'api.tishrei.test');
      expect(oidc.statusCode).toBe(200);
      expect(oidc.body.token_endpoint).toBe(asm.body.token_endpoint);
    });
  });

  describe('Dynamic Client Registration (RFC 7591)', () => {
    it('registers a public PKCE client and rejects insecure redirect URIs', async () => {
      const badRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Evil Client',
          redirect_uris: ['http://evil.example.com/callback'],
        });
      expect(badRes.statusCode).toBe(400);
      expect(badRes.body.error).toBe('invalid_redirect_uri');

      const okRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Google Gemini',
          redirect_uris: [geminiRedirectUri],
          token_endpoint_auth_method: 'none',
        });
      expect(okRes.statusCode).toBe(201);
      expect(okRes.body.client_id).toMatch(/^teb_client_/);
      expect(okRes.body.client_secret).toBeUndefined();
      expect(okRes.body.redirect_uris).toEqual([geminiRedirectUri]);
    });

    it('rejects redirect URIs with fragments, credentials, too many URIs, and unsupported metadata', async () => {
      const fragRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Fragment Client',
          redirect_uris: ['https://example.com/callback#frag'],
        });
      expect(fragRes.statusCode).toBe(400);
      expect(fragRes.body.error).toBe('invalid_redirect_uri');

      const credsRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Creds Client',
          redirect_uris: ['https://user:pass@example.com/callback'],
        });
      expect(credsRes.statusCode).toBe(400);
      expect(credsRes.body.error).toBe('invalid_redirect_uri');

      const tooManyRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Many URIs Client',
          redirect_uris: Array.from(
            { length: 11 },
            (_, i) => `https://example.com/cb-${i}`
          ),
        });
      expect(tooManyRes.statusCode).toBe(400);
      expect(tooManyRes.body.error).toBe('invalid_redirect_uri');

      const badGrantRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Bad Grant Client',
          redirect_uris: [geminiRedirectUri],
          grant_types: ['implicit'],
        });
      expect(badGrantRes.statusCode).toBe(400);
      expect(badGrantRes.body.error).toBe('invalid_client_metadata');

      const badResponseTypeRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Bad Response Type',
          redirect_uris: [geminiRedirectUri],
          response_types: ['token'],
        });
      expect(badResponseTypeRes.statusCode).toBe(400);
      expect(badResponseTypeRes.body.error).toBe('invalid_client_metadata');

      const badAuthMethodRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Bad Auth Method',
          redirect_uris: [geminiRedirectUri],
          token_endpoint_auth_method: 'private_key_jwt',
        });
      expect(badAuthMethodRes.statusCode).toBe(400);
      expect(badAuthMethodRes.body.error).toBe('invalid_client_metadata');
    });
  });

  describe('CORS for public MCP & OAuth discovery endpoints', () => {
    it('allows external browser Origins and exposes WWW-Authenticate', async () => {
      const prmRes = await request(app)
        .get('/.well-known/oauth-protected-resource')
        .set('Origin', 'https://claude.ai');
      expect(prmRes.statusCode).toBe(200);
      expect(prmRes.headers['access-control-allow-origin']).toBe('*');

      const mcpRes = await request(app)
        .post('/mcp')
        .set('Origin', 'https://claude.ai')
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(mcpRes.statusCode).toBe(401);
      expect(mcpRes.headers['access-control-allow-origin']).toBe('*');
      expect(mcpRes.headers['access-control-expose-headers']).toContain('WWW-Authenticate');
    });
  });

  describe('Full OAuth 2.1 + PKCE flow to /mcp, Refresh, and Revoke', () => {
    it('completes Gemini DCR -> authorize -> frontend approve -> token -> /mcp tool -> refresh -> revoke', async () => {
      // 1. Dynamic client registration
      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Google Gemini',
          redirect_uris: [geminiRedirectUri],
        });
      expect(regRes.statusCode).toBe(201);
      const { client_id: clientId } = regRes.body;

      // Rejects unregistered redirect_uri directly with 400 (no open redirect)
      const badRedirectRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: 'https://evil.example.com/steal',
          code_challenge: 'abc',
          code_challenge_method: 'S256',
        });
      expect(badRedirectRes.statusCode).toBe(400);

      // 2. Start authorization with PKCE S256
      const { codeVerifier, codeChallenge } = createPkcePair();
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          state: 'gemini-state-123',
          scope: 'offline_access read',
        });

      expect(authRes.statusCode).toBe(302);
      const consentRedirect = new URL(authRes.headers.location);
      expect(consentRedirect.pathname).toBe('/mcp/authorize');
      const requestId = consentRedirect.searchParams.get('request_id');
      expect(requestId).toBeTruthy();

      // 3. Frontend fetches consent screen details (with user's login JWT)
      const detailsRes = await request(app)
        .get(`/oauth/authorize/details/${requestId}`)
        .set('Authorization', `Bearer ${scannerJwt}`);

      expect(detailsRes.statusCode).toBe(200);
      expect(detailsRes.body.data.clientName).toBe('Google Gemini');
      expect(detailsRes.body.data.requestedScopes).toEqual(['read']);
      expect(detailsRes.body.data.allowedScopes).toEqual(['read', 'scan']);

      // Scanner cannot escalate to write scope
      const forbiddenRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId, approved: true, scopes: ['read', 'write'] });
      expect(forbiddenRes.statusCode).toBe(403);

      // 4. User clicks Approve on frontend
      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId, approved: true, scopes: ['read'] });

      expect(approveRes.statusCode).toBe(200);
      const callbackUrl = new URL(approveRes.body.data.redirectUrl);
      expect(`${callbackUrl.origin}${callbackUrl.pathname}`).toBe(geminiRedirectUri);
      expect(callbackUrl.searchParams.get('state')).toBe('gemini-state-123');
      const authCode = callbackUrl.searchParams.get('code');
      expect(authCode).toBeTruthy();

      // Replaying the same requestId is rejected
      const replayRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId, approved: true, scopes: ['read'] });
      expect(replayRes.statusCode).toBe(400);

      // 5. Gemini exchanges authorization_code + PKCE verifier (form-urlencoded) for tokens
      const tokenRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: codeVerifier,
        });

      expect(tokenRes.statusCode).toBe(200);
      expect(tokenRes.body.token_type).toBe('Bearer');
      expect(tokenRes.body.access_token).toMatch(new RegExp(`^${OAUTH_ACCESS_TOKEN_PREFIX}`));
      expect(tokenRes.body.refresh_token).toMatch(new RegExp(`^${OAUTH_REFRESH_TOKEN_PREFIX}`));
      expect(tokenRes.body.scope).toBe('read');

      const { access_token: accessToken, refresh_token: refreshToken } = tokenRes.body;

      // 6. Gemini calls /mcp tool using the OAuth access_token
      const mcpRes = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Accept', 'application/json, text/event-stream')
        .set('Content-Type', 'application/json')
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'get_event_attendees',
            arguments: { eventId: testEvent._id.toString() },
          },
        });

      expect(mcpRes.statusCode).toBe(200);
      const payload = JSON.parse(mcpRes.body.result.content[0].text);
      expect(payload.summary.totalAttendees).toBe(1);
      expect(payload.attendees[0].fullName).toBe('חיה מושקא');

      // 7. Gemini refreshes the access_token and receives the same refresh_token back
      const refreshRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
        });

      expect(refreshRes.statusCode).toBe(200);
      expect(refreshRes.body.access_token).not.toBe(accessToken);
      expect(refreshRes.body.refresh_token).toBe(refreshToken);

      // Old access_token is invalidated, new one works
      const oldTokenRes = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      expect(oldTokenRes.statusCode).toBe(401);

      const newTokenRes = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${refreshRes.body.access_token}`)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      expect(newTokenRes.statusCode).toBe(200);

      // 8. Website lists active OAuth connections
      const connRes = await request(app)
        .get('/oauth/connections')
        .set('Authorization', `Bearer ${scannerJwt}`);
      expect(connRes.statusCode).toBe(200);
      expect(connRes.body.data).toHaveLength(1);
      expect(connRes.body.data[0].clientName).toBe('Google Gemini');
      expect(connRes.body.data[0].accessTokenHash).toBeUndefined();

      // 9. Gemini revokes token via /oauth/revoke
      const revokeRes = await request(app)
        .post('/oauth/revoke')
        .type('form')
        .send({ token: refreshToken });
      expect(revokeRes.statusCode).toBe(200);

      const afterRevokeRes = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${refreshRes.body.access_token}`)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
      expect(afterRevokeRes.statusCode).toBe(401);
    });

    it('rejects wrong PKCE verifier and handles user denial cleanly', async () => {
      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Test Client',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      // Denial flow
      const pkce1 = createPkcePair();
      const auth1 = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce1.codeChallenge,
          code_challenge_method: 'S256',
          state: 'deny-state',
        });
      const reqId1 = new URL(auth1.headers.location).searchParams.get('request_id');
      const denyRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId: reqId1, approved: false });

      expect(denyRes.statusCode).toBe(200);
      const denyUrl = new URL(denyRes.body.data.redirectUrl);
      expect(denyUrl.searchParams.get('error')).toBe('access_denied');
      expect(denyUrl.searchParams.get('state')).toBe('deny-state');

      // Wrong PKCE verifier flow
      const pkce2 = createPkcePair();
      const auth2 = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce2.codeChallenge,
          code_challenge_method: 'S256',
        });
      const reqId2 = new URL(auth2.headers.location).searchParams.get('request_id');
      const approve2 = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId: reqId2, approved: true });
      const code2 = new URL(approve2.body.data.redirectUrl).searchParams.get('code');

      const badVerifierRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: code2,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: 'wrong-verifier-value',
        });
      expect(badVerifierRes.statusCode).toBe(400);
      expect(badVerifierRes.body.error).toBe('invalid_grant');
    });

    it('persists optional expiresInDays, enforces expiry on /mcp and refresh, and rejects invalid values', async () => {
      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Google Gemini Expiring',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      const pkce = createPkcePair();
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce.codeChallenge,
          code_challenge_method: 'S256',
          scope: 'read',
        });
      const requestId = new URL(authRes.headers.location).searchParams.get('request_id');

      // Invalid expiresInDays values are rejected with 400 without consuming request
      for (const badValue of [0, -1, 0.5, 9999]) {
        const badExpiryRes = await request(app)
          .post('/oauth/authorize/decision')
          .set('Authorization', `Bearer ${scannerJwt}`)
          .send({ requestId, approved: true, scopes: ['read'], expiresInDays: badValue });
        expect(badExpiryRes.statusCode).toBe(400);
      }

      // Valid expiresInDays: 30 persists on OAuthToken and shows in /oauth/connections
      const beforeMs = Date.now();
      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId, approved: true, scopes: ['read'], expiresInDays: 30 });
      expect(approveRes.statusCode).toBe(200);
      const authCode = new URL(approveRes.body.data.redirectUrl).searchParams.get('code');

      const tokenRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: pkce.codeVerifier,
        });
      expect(tokenRes.statusCode).toBe(200);

      const { access_token: accessToken, refresh_token: refreshToken } = tokenRes.body;

      const connRes = await request(app)
        .get('/oauth/connections')
        .set('Authorization', `Bearer ${scannerJwt}`);
      expect(connRes.statusCode).toBe(200);
      expect(connRes.body.data).toHaveLength(1);
      expect(connRes.body.data[0].refreshExpiresAt).toBeTruthy();

      const expMs = new Date(connRes.body.data[0].refreshExpiresAt).getTime();
      const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
      expect(expMs).toBeGreaterThanOrEqual(beforeMs + thirtyDaysMs - 5000);
      expect(expMs).toBeLessThanOrEqual(Date.now() + thirtyDaysMs + 5000);

      // Force refreshExpiresAt into the past -> both /mcp and refresh_token reject it
      await OAuthTokenModel.findByIdAndUpdate(connRes.body.data[0]._id, {
        refreshExpiresAt: new Date(Date.now() - 10_000),
      });

      const expiredMcpRes = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(expiredMcpRes.statusCode).toBe(401);

      const expiredRefreshRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
        });
      expect(expiredRefreshRes.statusCode).toBe(400);
      expect(expiredRefreshRes.body.error).toBe('invalid_grant');
    });

    it('allows owner to delete an OAuth connection and blocks another scanner', async () => {
      const otherScanner = await UserModel.create({
        tenantId,
        username: 'oauthscanner2',
        password: 'password123',
        name: 'סורק אחר',
        role: UserRole.Scanner,
        isActive: true,
      });
      const otherScannerJwt = signJwt(otherScanner);

      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Disconnect Test Client',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      const pkce = createPkcePair();
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce.codeChallenge,
          code_challenge_method: 'S256',
          scope: 'read',
        });
      const requestId = new URL(authRes.headers.location).searchParams.get('request_id');

      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId, approved: true, scopes: ['read'] });
      const authCode = new URL(approveRes.body.data.redirectUrl).searchParams.get('code');

      const tokenRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: pkce.codeVerifier,
        });
      const { access_token: accessToken } = tokenRes.body;

      const connRes = await request(app)
        .get('/oauth/connections')
        .set('Authorization', `Bearer ${scannerJwt}`);
      const connId = connRes.body.data[0]._id;

      // Another scanner is blocked with 403
      const forbiddenDel = await request(app)
        .delete(`/oauth/connections/${connId}`)
        .set('Authorization', `Bearer ${otherScannerJwt}`);
      expect(forbiddenDel.statusCode).toBe(403);

      // Owner disconnects successfully
      const okDel = await request(app)
        .delete(`/oauth/connections/${connId}`)
        .set('Authorization', `Bearer ${scannerJwt}`);
      expect(okDel.statusCode).toBe(200);

      // Token no longer works on /mcp
      const afterDelMcp = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(afterDelMcp.statusCode).toBe(401);
    });

    it('validates PKCE format (RFC 7636) and rejects duplicate query params', async () => {
      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'PKCE Strict Client',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      // Duplicate query parameter -> 400 invalid_request
      const dupRes = await request(app).get(
        `/oauth/authorize?response_type=code&client_id=${clientId}&client_id=other&redirect_uri=${encodeURIComponent(
          geminiRedirectUri
        )}`
      );
      expect(dupRes.statusCode).toBe(400);
      expect(dupRes.body.error).toBe('invalid_request');

      // Short code_challenge -> redirects with error=invalid_request
      const badChallengeRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: 'too-short',
          code_challenge_method: 'S256',
        });
      expect(badChallengeRes.statusCode).toBe(302);
      expect(new URL(badChallengeRes.headers.location).searchParams.get('error')).toBe(
        'invalid_request'
      );

      // Valid challenge, short code_verifier -> 400 invalid_grant
      const pkce = createPkcePair();
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce.codeChallenge,
          code_challenge_method: 'S256',
        });
      const requestId = new URL(authRes.headers.location).searchParams.get('request_id');
      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId, approved: true, scopes: ['read'] });
      const authCode = new URL(approveRes.body.data.redirectUrl).searchParams.get('code');

      const shortVerifierRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: 'short',
        });
      expect(shortVerifierRes.statusCode).toBe(400);
      expect(shortVerifierRes.body.error).toBe('invalid_grant');
    });

    it('validates RFC 8707 resource indicator across authorize and token endpoints', async () => {
      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Resource Client',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      // Mismatched resource on /oauth/authorize -> error=invalid_target
      const pkce1 = createPkcePair();
      const badAuthRes = await request(app)
        .get('/oauth/authorize')
        .set('Host', 'api.tishrei.test')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce1.codeChallenge,
          code_challenge_method: 'S256',
          resource: 'https://other-server.example.com/mcp',
        });
      expect(badAuthRes.statusCode).toBe(302);
      expect(new URL(badAuthRes.headers.location).searchParams.get('error')).toBe(
        'invalid_target'
      );

      // Matching resource with trailing slash succeeds on authorize, mismatched fails on token
      const pkce2 = createPkcePair();
      const okAuthRes = await request(app)
        .get('/oauth/authorize')
        .set('Host', 'api.tishrei.test')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce2.codeChallenge,
          code_challenge_method: 'S256',
          resource: 'http://api.tishrei.test/mcp/',
        });
      expect(okAuthRes.statusCode).toBe(302);
      const reqId = new URL(okAuthRes.headers.location).searchParams.get('request_id');
      expect(reqId).toBeTruthy();

      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId: reqId, approved: true, scopes: ['read'] });
      const authCode = new URL(approveRes.body.data.redirectUrl).searchParams.get('code');

      const badTokenResource = await request(app)
        .post('/oauth/token')
        .set('Host', 'api.tishrei.test')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: pkce2.codeVerifier,
          resource: 'https://other-server.example.com/mcp',
        });
      expect(badTokenResource.statusCode).toBe(400);
      expect(badTokenResource.body.error).toBe('invalid_target');
    });

    it('revokes issued tokens automatically on authorization_code replay (RFC 6749 §4.1.2)', async () => {
      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Replay Test Client',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      const pkce = createPkcePair();
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce.codeChallenge,
          code_challenge_method: 'S256',
        });
      const requestId = new URL(authRes.headers.location).searchParams.get('request_id');
      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId, approved: true, scopes: ['read'] });
      const authCode = new URL(approveRes.body.data.redirectUrl).searchParams.get('code');

      // First exchange succeeds
      const firstTokenRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: pkce.codeVerifier,
        });
      expect(firstTokenRes.statusCode).toBe(200);
      const { access_token: accessToken, refresh_token: refreshToken } = firstTokenRes.body;

      // Second exchange (replay) fails with invalid_grant AND revokes existing tokens
      const replayRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: pkce.codeVerifier,
        });
      expect(replayRes.statusCode).toBe(400);
      expect(replayRes.body.error).toBe('invalid_grant');

      const mcpAfterReplay = await request(app)
        .post('/mcp')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(mcpAfterReplay.statusCode).toBe(401);

      const refreshAfterReplay = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
        });
      expect(refreshAfterReplay.statusCode).toBe(400);
      expect(refreshAfterReplay.body.error).toBe('invalid_grant');
    });

    it('enforces client_secret_basic and client_secret_post on /oauth/token and /oauth/revoke', async () => {
      // client_secret_basic client
      const basicReg = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Basic Confidential Client',
          redirect_uris: [geminiRedirectUri],
          token_endpoint_auth_method: 'client_secret_basic',
        });
      expect(basicReg.statusCode).toBe(201);
      const basicClientId = basicReg.body.client_id;
      const basicSecret = basicReg.body.client_secret;
      expect(basicSecret).toBeTruthy();

      const pkce1 = createPkcePair();
      const auth1 = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: basicClientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce1.codeChallenge,
          code_challenge_method: 'S256',
        });
      const reqId1 = new URL(auth1.headers.location).searchParams.get('request_id');
      const approve1 = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId: reqId1, approved: true, scopes: ['read'] });
      const code1 = new URL(approve1.body.data.redirectUrl).searchParams.get('code');

      // Wrong auth method (post instead of basic) -> 401
      const wrongMethodRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: code1,
          redirect_uri: geminiRedirectUri,
          client_id: basicClientId,
          client_secret: basicSecret,
          code_verifier: pkce1.codeVerifier,
        });
      expect(wrongMethodRes.statusCode).toBe(401);

      // Wrong secret via Basic -> 401
      const badBasicHeader =
        'Basic ' + Buffer.from(`${basicClientId}:wrong-secret`).toString('base64');
      const wrongSecretRes = await request(app)
        .post('/oauth/token')
        .set('Authorization', badBasicHeader)
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: code1,
          redirect_uri: geminiRedirectUri,
          code_verifier: pkce1.codeVerifier,
        });
      expect(wrongSecretRes.statusCode).toBe(401);

      // Valid Basic auth succeeds
      const okBasicHeader =
        'Basic ' + Buffer.from(`${basicClientId}:${basicSecret}`).toString('base64');
      const okBasicTokenRes = await request(app)
        .post('/oauth/token')
        .set('Authorization', okBasicHeader)
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: code1,
          redirect_uri: geminiRedirectUri,
          code_verifier: pkce1.codeVerifier,
        });
      expect(okBasicTokenRes.statusCode).toBe(200);

      // Unauthenticated revoke for confidential client is rejected with 401
      const unauthRevokeRes = await request(app)
        .post('/oauth/revoke')
        .type('form')
        .send({ token: okBasicTokenRes.body.refresh_token });
      expect(unauthRevokeRes.statusCode).toBe(401);

      // Authenticated revoke succeeds
      const authRevokeRes = await request(app)
        .post('/oauth/revoke')
        .set('Authorization', okBasicHeader)
        .type('form')
        .send({ token: okBasicTokenRes.body.refresh_token });
      expect(authRevokeRes.statusCode).toBe(200);

      // client_secret_post client
      const postReg = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Post Confidential Client',
          redirect_uris: [geminiRedirectUri],
          token_endpoint_auth_method: 'client_secret_post',
        });
      expect(postReg.statusCode).toBe(201);
      const postClientId = postReg.body.client_id;
      const postSecret = postReg.body.client_secret;

      const pkce2 = createPkcePair();
      const auth2 = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: postClientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce2.codeChallenge,
          code_challenge_method: 'S256',
        });
      const reqId2 = new URL(auth2.headers.location).searchParams.get('request_id');
      const approve2 = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${scannerJwt}`)
        .send({ requestId: reqId2, approved: true, scopes: ['read'] });
      const code2 = new URL(approve2.body.data.redirectUrl).searchParams.get('code');

      const okPostTokenRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: code2,
          redirect_uri: geminiRedirectUri,
          client_id: postClientId,
          client_secret: postSecret,
          code_verifier: pkce2.codeVerifier,
        });
      expect(okPostTokenRes.statusCode).toBe(200);
    });

    it('strips write scope on refresh_token when an Admin is downgraded to Scanner', async () => {
      const adminUser = await UserModel.create({
        tenantId,
        username: 'downgradeadmin',
        password: 'password123',
        name: 'מנהל לפני הורדה',
        role: UserRole.Admin,
        isActive: true,
      });
      const adminJwt = signJwt(adminUser);

      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'Downgrade Test Client',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      const pkce = createPkcePair();
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce.codeChallenge,
          code_challenge_method: 'S256',
          scope: 'read write',
        });
      const requestId = new URL(authRes.headers.location).searchParams.get('request_id');
      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${adminJwt}`)
        .send({ requestId, approved: true, scopes: ['read', 'write'] });
      const authCode = new URL(approveRes.body.data.redirectUrl).searchParams.get('code');

      const tokenRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: pkce.codeVerifier,
        });
      expect(tokenRes.statusCode).toBe(200);
      expect(tokenRes.body.scope).toBe('read write');

      // Downgrade user to Scanner
      await UserModel.findByIdAndUpdate(adminUser._id, { role: UserRole.Scanner });

      const refreshRes = await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: tokenRes.body.refresh_token,
          client_id: clientId,
        });
      expect(refreshRes.statusCode).toBe(200);
      expect(refreshRes.body.scope).toBe('read');
    });

    it('blocks Admin from revoking a SuperAdmin OAuth connection', async () => {
      const superAdmin = await UserModel.create({
        username: 'superowner',
        password: 'password123',
        name: 'מנהל ראשי',
        role: UserRole.SuperAdmin,
        isActive: true,
      });
      const adminUser = await UserModel.create({
        tenantId,
        username: 'regularadmin',
        password: 'password123',
        name: 'מנהל רגיל',
        role: UserRole.Admin,
        isActive: true,
      });
      const superJwt = signJwt(superAdmin);
      const adminJwt = signJwt(adminUser);

      const regRes = await request(app)
        .post('/oauth/register')
        .send({
          client_name: 'SuperAdmin Client',
          redirect_uris: [geminiRedirectUri],
        });
      const { client_id: clientId } = regRes.body;

      const pkce = createPkcePair();
      const authRes = await request(app)
        .get('/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: geminiRedirectUri,
          code_challenge: pkce.codeChallenge,
          code_challenge_method: 'S256',
        });
      const requestId = new URL(authRes.headers.location).searchParams.get('request_id');
      const approveRes = await request(app)
        .post('/oauth/authorize/decision')
        .set('Authorization', `Bearer ${superJwt}`)
        .send({ requestId, approved: true, scopes: ['read'] });
      const authCode = new URL(approveRes.body.data.redirectUrl).searchParams.get('code');

      await request(app)
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: geminiRedirectUri,
          client_id: clientId,
          code_verifier: pkce.codeVerifier,
        });

      const connRes = await request(app)
        .get('/oauth/connections')
        .set('Authorization', `Bearer ${superJwt}`);
      const connId = connRes.body.data[0]._id;

      // Regular Admin is blocked with 403
      const adminDel = await request(app)
        .delete(`/oauth/connections/${connId}`)
        .set('Authorization', `Bearer ${adminJwt}`);
      expect(adminDel.statusCode).toBe(403);

      // SuperAdmin can revoke their own connection
      const superDel = await request(app)
        .delete(`/oauth/connections/${connId}`)
        .set('Authorization', `Bearer ${superJwt}`);
      expect(superDel.statusCode).toBe(200);
    });
  });
});
