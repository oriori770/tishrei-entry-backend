import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../../index';
import { EntryModel } from '../../models/Entry';
import { EventModel } from '../../models/Event';
import { ParticipantModel } from '../../models/Participant';
import { UserModel } from '../../models/User';
import { TenantModel } from '../../models/Tenant';
import { createTestTenant } from '../helpers/tenantHelper';
import { GroupType, UserRole } from '../../types';
import { recommendationClient } from '../../services/recommendationClient';

describe('Recommendation Service Sync Hooks', () => {
  let adminToken: string;
  let participant: any;
  let event: any;
  let tenantId: any;

  const prevUrl = process.env.RECOMMENDATION_SERVICE_URL;
  const prevSecret = process.env.INTERNAL_SERVICE_SECRET;
  const prevEnabled = process.env.RECOMMENDATION_SYNC_ENABLED;

  beforeEach(async () => {
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});
    await TenantModel.deleteMany({});

    const tenant = await createTestTenant();
    tenantId = tenant._id;

    process.env.RECOMMENDATION_SERVICE_URL = 'http://rec-test.local:8001';
    process.env.INTERNAL_SERVICE_SECRET = 'test-internal-secret';
    process.env.RECOMMENDATION_SYNC_ENABLED = 'true';

    const adminUser = await UserModel.create({
      tenantId,
      username: 'syncadmin',
      password: 'password123',
      name: 'Sync Admin',
      role: UserRole.Admin,
      isActive: true,
    });

    adminToken = jwt.sign(
      { userId: adminUser._id, role: adminUser.role, tenantId: tenantId.toString() },
      process.env.JWT_SECRET || 'test-secret',
      { expiresIn: '1h' } as any
    );

    participant = await ParticipantModel.create({
      tenantId,
      name: 'ישראל',
      family: 'ישראלי',
      groupType: GroupType.ApartmentPlusPrograms,
      phone: '0507778888',
      isApproved: true,
      barcode: 'sync-barcode-1',
    });

    event = await EventModel.create({
      tenantId,
      name: 'כנס ראש השנה',
      date: new Date(),
      isActive: true,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.RECOMMENDATION_SERVICE_URL = prevUrl;
    process.env.INTERNAL_SERVICE_SECRET = prevSecret;
    process.env.RECOMMENDATION_SYNC_ENABLED = prevEnabled;
  });

  it('calls notifyEntryCreated on barcode scan and skips on duplicate 409', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'updated' }),
    } as Response);

    const res1 = await request(app)
      .post('/api/entries/barcode')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ barcode: 'sync-barcode-1', eventId: event._id, method: 'barcode' });

    expect(res1.statusCode).toBe(201);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('http://rec-test.local:8001/api/profiles/entries');
    const init = fetchSpy.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)['X-Service-Secret']).toBe('test-internal-secret');

    // Duplicate scan -> 409 should NOT trigger another sync
    const res2 = await request(app)
      .post('/api/entries/barcode')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ barcode: 'sync-barcode-1', eventId: event._id, method: 'barcode' });

    expect(res2.statusCode).toBe(409);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('does not fail entry creation when recommendation service is unreachable', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await request(app)
      .post('/api/entries')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ participantId: participant._id, eventId: event._id, method: 'manual' });

    expect(res.statusCode).toBe(201);
    await new Promise((r) => setTimeout(r, 20));
    expect(warnSpy).toHaveBeenCalled();
  });

  it('calls notifyParticipantRecompute on entry deletion', async () => {
    const entry = await EntryModel.create({
      tenantId,
      participantId: participant._id,
      eventId: event._id,
      scannerId: participant._id,
      method: 'manual',
    });

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'recomputed' }),
    } as Response);

    const res = await request(app)
      .delete(`/api/entries/${entry._id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      `http://rec-test.local:8001/api/profiles/participants/${participant._id}/recompute?tenant_id=${tenantId.toString()}`
    );
  });

  it('triggers classifyEvent on createEvent without category, and skips when manual category provided', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ category_key: 'conference' }),
    } as Response);

    const resAuto = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'התוועדות יט כסלו', date: new Date().toISOString() });

    expect(resAuto.statusCode).toBe(201);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toContain(`/api/events/${resAuto.body.data._id}/classify?force=false`);

    const resManual = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'אירוע ידני', date: new Date().toISOString(), category: 'workshop' });

    expect(resManual.statusCode).toBe(201);
    expect(resManual.body.data.category).toBe('workshop');
    expect(resManual.body.data.categorySource).toBe('manual');
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('skips recommendationClient network call when RECOMMENDATION_SYNC_ENABLED=false', async () => {
    process.env.RECOMMENDATION_SYNC_ENABLED = 'false';
    const fetchSpy = jest.spyOn(global, 'fetch');
    await recommendationClient.notifyEntryCreated({
      participant_id: 'p1',
      event_id: 'e1',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('Recommendation BFF Proxy Routes (/api/recommendations)', () => {
  let adminToken: string;
  let scannerToken: string;
  let tenantId: any;
  let proxyEvent: any;

  const prevUrl = process.env.RECOMMENDATION_SERVICE_URL;
  const prevSecret = process.env.INTERNAL_SERVICE_SECRET;

  beforeEach(async () => {
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});
    await TenantModel.deleteMany({});

    const tenant = await createTestTenant();
    tenantId = tenant._id;

    process.env.RECOMMENDATION_SERVICE_URL = 'http://rec-test.local:8001';
    process.env.INTERNAL_SERVICE_SECRET = 'test-internal-secret';

    const adminUser = await UserModel.create({
      tenantId,
      username: 'proxyadmin',
      password: 'password123',
      name: 'Proxy Admin',
      role: UserRole.Admin,
      isActive: true,
    });

    const scannerUser = await UserModel.create({
      tenantId,
      username: 'proxyscanner',
      password: 'password123',
      name: 'Proxy Scanner',
      role: UserRole.Scanner,
      isActive: true,
    });

    proxyEvent = await EventModel.create({
      tenantId,
      name: 'אירוע פרוקסי',
      date: new Date(),
      isActive: true,
    });

    adminToken = jwt.sign(
      { userId: adminUser._id, role: adminUser.role, tenantId: tenantId.toString() },
      process.env.JWT_SECRET || 'test-secret',
      { expiresIn: '1h' } as any
    );

    scannerToken = jwt.sign(
      { userId: scannerUser._id, role: scannerUser.role, tenantId: tenantId.toString() },
      process.env.JWT_SECRET || 'test-secret',
      { expiresIn: '1h' } as any
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env.RECOMMENDATION_SERVICE_URL = prevUrl;
    process.env.INTERNAL_SERVICE_SECRET = prevSecret;
  });

  it('rejects unauthenticated requests with 401 and scanner role with 403', async () => {
    const eventId = new mongoose.Types.ObjectId().toString();

    const unauth = await request(app).post(`/api/recommendations/events/${eventId}`);
    expect(unauth.statusCode).toBe(401);

    const forbidden = await request(app)
      .post(`/api/recommendations/events/${eventId}`)
      .set('Authorization', `Bearer ${scannerToken}`);
    expect(forbidden.statusCode).toBe(403);
  });

  it('returns 400 for invalid eventId without calling recommendation service', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');

    const res = await request(app)
      .post('/api/recommendations/events/bad-id')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('proxies POST /api/recommendations/events/:eventId and forwards query params', async () => {
    const eventId = proxyEvent._id.toString();
    const mockRecs = [
      {
        participant_id: 'p1',
        participant_name: 'יעל כהן',
        score: 92,
        reasoning: 'השתתפה ב-5 אירועים דומים',
        breakdown: { category_attendances: 5 },
      },
    ];

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => mockRecs,
    } as Response);

    const res = await request(app)
      .post(`/api/recommendations/events/${eventId}?top_k=15&exclude_checked_in=true`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual(mockRecs);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      `http://rec-test.local:8001/api/recommendations/events/${eventId}?top_k=15&exclude_checked_in=true&tenant_id=${tenantId.toString()}`
    );
  });

  it('accepts JSON "null" body sent by axios.post(url, null) without SyntaxError', async () => {
    const eventId = proxyEvent._id.toString();
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => [],
    } as Response);

    const res = await request(app)
      .post(`/api/recommendations/events/${eventId}?top_k=10&exclude_checked_in=false`)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'application/json')
      .send('null');

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual([]);
  });

  it('returns friendly Hebrew 400 error on malformed JSON body', async () => {
    const eventId = proxyEvent._id.toString();

    const res = await request(app)
      .post(`/api/recommendations/events/${eventId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'application/json')
      .send('{invalid-json');

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('פורמט הנתונים (JSON) שנשלח אינו תקין');
  });

  it('returns 503 when recommendation service is unreachable', async () => {
    const eventId = proxyEvent._id.toString();
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));

    const res = await request(app)
      .post(`/api/recommendations/events/${eventId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toBe(503);
    expect(res.body.success).toBe(false);
  });

  it('proxies GET /categories, POST /events/:id/classify, and POST /backfill', async () => {
    const eventId = proxyEvent._id.toString();
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ key: 'conference', display_name: 'כנס / מעמד', description: 'כנסים' }],
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          event_id: eventId,
          category_key: 'conference',
          time_bucket: 'evening_17_21',
          confidence: 0.95,
          reasoning: 'ok',
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'success', participants_updated: 3 }),
      } as Response);

    const catsRes = await request(app)
      .get('/api/recommendations/categories')
      .set('Authorization', `Bearer ${scannerToken}`);
    expect(catsRes.statusCode).toBe(200);
    expect(catsRes.body.data[0].key).toBe('conference');

    const classifyRes = await request(app)
      .post(`/api/recommendations/events/${eventId}/classify?force=true`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(classifyRes.statusCode).toBe(200);
    expect(classifyRes.body.data.category_key).toBe('conference');

    const backfillRes = await request(app)
      .post('/api/recommendations/backfill')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(backfillRes.statusCode).toBe(200);
    expect(backfillRes.body.data.participants_updated).toBe(3);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});
