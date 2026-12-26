import crypto from 'crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../index';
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

  const geminiRedirectUri = 'https://oauth-redirect.googleusercontent.com/r/custom-mcp-test';

  beforeEach(async () => {
    await OAuthTokenModel.deleteMany({});
    await OAuthAuthCodeModel.deleteMany({});
    await OAuthAuthRequestModel.deleteMany({});
    await OAuthClientModel.deleteMany({});
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});

    scannerUser = await UserModel.create({
      username: 'oauthscanner',
      password: 'password123',
      name: 'סורק גמיני',
      role: UserRole.Scanner,
      isActive: true,
    });
    scannerJwt = signJwt(scannerUser);

    testEvent = await EventModel.create({
      name: 'התוועדות ראש השנה',
      date: new Date('2026-09-12T19:00:00Z'),
      isActive: true,
    });

    const participant = await ParticipantModel.create({
      name: 'חיה',
      family: 'מושקא',
      phone: '0509998888',
      city: 'כפר חב"ד',
      groupType: GroupType.Women,
      isApproved: true,
      barcode: 'BC-OAUTH-1',
    });

    await EntryModel.create({
      participantId: participant._id,
      eventId: testEvent._id,
      scannerId: scannerUser._id,
      method: 'barcode',
      entryTime: new Date('2026-09-12T19:15:00Z'),
    });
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
      for (const badValue of [0, -1, 9999]) {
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
  });
});
