import request from 'supertest';
import { OAuth2Client } from 'google-auth-library';
import app from '../../index'; // Assuming we exported the app
import { UserModel } from '../../models/User';
import { TenantModel } from '../../models/Tenant';
import { createTestTenant } from '../helpers/tenantHelper';
import {
  GoogleLoginCodeModel,
  hashGoogleLoginCode,
} from '../../models/GoogleLoginCode';
import { UserRole } from '../../types';
import jwt from 'jsonwebtoken';

describe('Auth Endpoints', () => {
  let tenantId: any;

  beforeEach(async () => {
    await GoogleLoginCodeModel.deleteMany({});
    await UserModel.deleteMany({});
    await TenantModel.deleteMany({});
    const tenant = await createTestTenant();
    tenantId = tenant._id;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const getValidUser = () => ({
    tenantId,
    username: 'testadmin',
    password: 'password123',
    name: 'Admin User',
    role: UserRole.Admin,
    isActive: true,
  });

  describe('POST /api/auth/login', () => {
    it('should login successfully with valid credentials', async () => {
      const validUser = getValidUser();
      // Create user directly via model
      const user = new UserModel(validUser);
      await user.save();

      const res = await request(app)
        .post('/api/auth/login')
        .send({
          username: validUser.username,
          password: validUser.password,
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveProperty('token');
      expect(res.body.data).toHaveProperty('tenant');
      expect(res.body.data.user).toHaveProperty('username', validUser.username.toLowerCase());
      expect(res.body.data.user).not.toHaveProperty('password');
    });

    it('should fail with missing fields', async () => {
      const validUser = getValidUser();
      const res = await request(app)
        .post('/api/auth/login')
        .send({
          username: validUser.username,
        });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe('שם משתמש וסיסמה נדרשים');
    });

    it('should fail with wrong password', async () => {
      const validUser = getValidUser();
      const user = new UserModel(validUser);
      await user.save();

      const res = await request(app)
        .post('/api/auth/login')
        .send({
          username: validUser.username,
          password: 'wrongpassword',
        });

      expect(res.statusCode).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe('שם משתמש או סיסמה שגויים');
    });

    it('should fail if user is not active', async () => {
      const validUser = getValidUser();
      const user = new UserModel({ ...validUser, isActive: false });
      await user.save();

      const res = await request(app)
        .post('/api/auth/login')
        .send({
          username: validUser.username,
          password: validUser.password,
        });

      expect(res.statusCode).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toBe('המשתמש לא פעיל');
    });
  });

  describe('GET /api/auth/profile', () => {
    it('should retrieve profile with a valid token', async () => {
      const validUser = getValidUser();
      const user = new UserModel(validUser);
      await user.save();

      const token = jwt.sign(
        { userId: user._id, role: user.role, tenantId: tenantId.toString() },
        process.env.JWT_SECRET || 'test-secret',
        { expiresIn: '1h' } as any
      );

      const res = await request(app)
        .get('/api/auth/profile')
        .set('Authorization', `Bearer ${token}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.username).toBe(validUser.username.toLowerCase());
    });

    it('should fail without a token', async () => {
      const res = await request(app).get('/api/auth/profile');
      expect(res.statusCode).toBe(401);
      expect(res.body.success).toBe(false);
    });
  });

  describe('POST /api/auth/google-redirect & POST /api/auth/google-exchange', () => {
    it('redirects with google_error when g_csrf_token is missing or mismatched', async () => {
      const missingRes = await request(app)
        .post('/api/auth/google-redirect')
        .set('Origin', 'https://accounts.google.com')
        .type('form')
        .send({ credential: 'fake-id-token' });

      expect(missingRes.statusCode).toBe(302);
      const missingUrl = new URL(missingRes.headers.location);
      expect(missingUrl.pathname).toBe('/login');
      expect(missingUrl.searchParams.get('google_error')).toContain('אימות האבטחה');

      const mismatchRes = await request(app)
        .post('/api/auth/google-redirect')
        .set('Origin', 'https://accounts.google.com')
        .set('Cookie', 'g_csrf_token=cookie-token')
        .type('form')
        .send({ credential: 'fake-id-token', g_csrf_token: 'body-token' });

      expect(mismatchRes.statusCode).toBe(302);
      const mismatchUrl = new URL(mismatchRes.headers.location);
      expect(mismatchUrl.searchParams.get('google_error')).toContain('אימות האבטחה');
    });

    it('allows Origin: null sent by Chrome on cross-site Google form POST redirects', async () => {
      const res = await request(app)
        .post('/api/auth/google-redirect')
        .set('Origin', 'null')
        .type('form')
        .send({ credential: 'fake-id-token' });

      expect(res.statusCode).toBe(302);
      const redirectUrl = new URL(res.headers.location);
      expect(redirectUrl.pathname).toBe('/login');
      expect(redirectUrl.searchParams.get('google_error')).toContain('אימות האבטחה');
    });

    it('accepts accounts.google.com Origin, issues a single-use google_code, and exchanges it once', async () => {
      const user = await UserModel.create({
        ...getValidUser(),
        email: 'googleuser@example.com',
      });

      jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(async () => ({
        getPayload: () => ({
          email: 'googleuser@example.com',
          email_verified: true,
        }),
      }) as any);

      const redirectRes = await request(app)
        .post('/api/auth/google-redirect')
        .set('Origin', 'https://accounts.google.com')
        .set('Cookie', 'g_csrf_token=csrf-123')
        .type('form')
        .send({ credential: 'valid-id-token', g_csrf_token: 'csrf-123' });

      expect(redirectRes.statusCode).toBe(302);
      const redirectUrl = new URL(redirectRes.headers.location);
      expect(redirectUrl.pathname).toBe('/login');
      const googleCode = redirectUrl.searchParams.get('google_code');
      expect(googleCode).toBeTruthy();

      // First exchange succeeds and returns JWT + user without password
      const exchangeRes = await request(app)
        .post('/api/auth/google-exchange')
        .send({ code: googleCode });

      expect(exchangeRes.statusCode).toBe(200);
      expect(exchangeRes.body.success).toBe(true);
      expect(exchangeRes.body.data.token).toBeTruthy();
      expect(exchangeRes.body.data.user.username).toBe(user.username);
      expect(exchangeRes.body.data.user.password).toBeUndefined();

      // Replay fails with 401
      const replayRes = await request(app)
        .post('/api/auth/google-exchange')
        .send({ code: googleCode });
      expect(replayRes.statusCode).toBe(401);
      expect(replayRes.body.success).toBe(false);
    });

    it('redirects with Hebrew google_error for unregistered or inactive users', async () => {
      jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(async () => ({
        getPayload: () => ({
          email: 'unknown@example.com',
          email_verified: true,
        }),
      }) as any);

      const notFoundRes = await request(app)
        .post('/api/auth/google-redirect')
        .set('Cookie', 'g_csrf_token=csrf-abc')
        .type('form')
        .send({ credential: 'valid-id-token', g_csrf_token: 'csrf-abc' });

      expect(notFoundRes.statusCode).toBe(302);
      expect(
        new URL(notFoundRes.headers.location).searchParams.get('google_error')
      ).toContain('משתמש לא נמצא במערכת');

      await UserModel.create({
        ...getValidUser(),
        username: 'inactivegoogle',
        email: 'inactive@example.com',
        isActive: false,
      });

      jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(async () => ({
        getPayload: () => ({
          email: 'inactive@example.com',
          email_verified: true,
        }),
      }) as any);

      const inactiveRes = await request(app)
        .post('/api/auth/google-redirect')
        .set('Cookie', 'g_csrf_token=csrf-def')
        .type('form')
        .send({ credential: 'valid-id-token', g_csrf_token: 'csrf-def' });

      expect(inactiveRes.statusCode).toBe(302);
      expect(
        new URL(inactiveRes.headers.location).searchParams.get('google_error')
      ).toContain('המשתמש לא פעיל');
    });

    it('rejects expired or invalid google_code on exchange', async () => {
      const user = await UserModel.create({
        ...getValidUser(),
        email: 'expired@example.com',
      });

      const expiredCode = 'expired-code-123';
      await GoogleLoginCodeModel.create({
        codeHash: hashGoogleLoginCode(expiredCode),
        userId: user._id,
        expiresAt: new Date(Date.now() - 5000),
      });

      const expiredRes = await request(app)
        .post('/api/auth/google-exchange')
        .send({ code: expiredCode });
      expect(expiredRes.statusCode).toBe(401);

      const invalidRes = await request(app)
        .post('/api/auth/google-exchange')
        .send({ code: 'does-not-exist' });
      expect(invalidRes.statusCode).toBe(401);
    });
  });
});
