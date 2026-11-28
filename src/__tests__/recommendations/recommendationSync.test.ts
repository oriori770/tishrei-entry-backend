import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../index';
import { EntryModel } from '../../models/Entry';
import { EventModel } from '../../models/Event';
import { ParticipantModel } from '../../models/Participant';
import { UserModel } from '../../models/User';
import { GroupType, UserRole } from '../../types';
import { recommendationClient } from '../../services/recommendationClient';

describe('Recommendation Service Sync Hooks', () => {
  let adminToken: string;
  let participant: any;
  let event: any;

  const prevUrl = process.env.RECOMMENDATION_SERVICE_URL;
  const prevSecret = process.env.INTERNAL_SERVICE_SECRET;
  const prevEnabled = process.env.RECOMMENDATION_SYNC_ENABLED;

  beforeEach(async () => {
    await EntryModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    await EventModel.deleteMany({});
    await UserModel.deleteMany({});

    process.env.RECOMMENDATION_SERVICE_URL = 'http://rec-test.local:8001';
    process.env.INTERNAL_SERVICE_SECRET = 'test-internal-secret';
    process.env.RECOMMENDATION_SYNC_ENABLED = 'true';

    const adminUser = await UserModel.create({
      username: 'syncadmin',
      password: 'password123',
      name: 'Sync Admin',
      role: UserRole.Admin,
      isActive: true,
    });

    adminToken = jwt.sign(
      { userId: adminUser._id, role: adminUser.role },
      process.env.JWT_SECRET || 'test-secret',
      { expiresIn: '1h' } as any
    );

    participant = await ParticipantModel.create({
      name: 'ישראל',
      family: 'ישראלי',
      groupType: GroupType.ApartmentPlusPrograms,
      phone: '0507778888',
      isApproved: true,
      barcode: 'sync-barcode-1',
    });

    event = await EventModel.create({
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
      `http://rec-test.local:8001/api/profiles/participants/${participant._id}/recompute`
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
