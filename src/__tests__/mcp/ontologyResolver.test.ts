import mongoose from 'mongoose';
import { TenantModel } from '../../models/Tenant';
import {
  clearTenantContextCache,
  getTenantContext,
  invalidateTenantContext,
} from '../../mcp/ontology/contextLoader';
import {
  OntologyResolutionError,
  escapeRegex,
  normalizeDocument,
  translateSemanticFilters,
} from '../../mcp/ontology/resolver';

describe('MCP Ontology Loader & Resolver (Unit)', () => {
  let tenantId: string;

  beforeEach(async () => {
    clearTenantContextCache();
    await TenantModel.deleteMany({});

    const tenant = await TenantModel.create({
      slug: 'donors-org',
      name: 'עמותת התורמים',
      groupTypes: [
        { key: 'vip', label: 'תורם VIP', isActive: true },
        { key: 'regular', label: 'תורם רגיל', isActive: true },
      ],
      categories: [
        {
          key: 'gala',
          display_name: 'ערב גאלה',
          description: 'ערבי התרמה שנתיים',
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
          Event: { singular: 'ערב התרמה', plural: 'ערבי התרמה' },
        },
        fieldLabels: {
          groupType: 'דרגת תרומה',
        },
        hiddenFields: ['phone'],
        policies: ['תורמי VIP נכנסים משער ראשי החל מ-18:00'],
      },
      isActive: true,
    });

    tenantId = tenant._id.toString();
  });

  it('loads TenantContext with merged terminology, auto-policies, custom policies, and hiddenFields mirroring', async () => {
    const ctx = await getTenantContext(tenantId);
    expect(ctx).not.toBeNull();
    expect(ctx!.terminology.Participant).toEqual({
      singular: 'תורם',
      plural: 'תורמים',
    });
    expect(ctx!.terminology.Event).toEqual({
      singular: 'ערב התרמה',
      plural: 'ערבי התרמה',
    });
    // Entry falls back to default terminology when omitted
    expect(ctx!.terminology.Entry).toEqual({
      singular: 'כניסה',
      plural: 'כניסות',
    });

    // Policies include both settings-derived and custom ontology policies
    expect(ctx!.policies.some((p) => p.includes('נדרש אישור מנהל'))).toBe(true);
    expect(ctx!.policies.some((p) => p.includes('כניסה ידנית (manual) חסומה'))).toBe(true);
    expect(ctx!.policies).toContain('תורמי VIP נכנסים משער ראשי החל מ-18:00');

    // Hiding "phone" hides both Participant.phone and Entry.participantPhone
    const participantBdts = ctx!.entities.Participant.fields.map((f) => f.bdt);
    const entryBdts = ctx!.entities.Entry.fields.map((f) => f.bdt);
    expect(participantBdts).not.toContain('phone');
    expect(participantBdts).not.toContain('barcode');
    expect(entryBdts).not.toContain('participantPhone');

    // Custom fieldLabels apply to both groupType and participantGroupType
    const gtField = ctx!.entities.Participant.fields.find((f) => f.bdt === 'groupType');
    const entryGtField = ctx!.entities.Entry.fields.find(
      (f) => f.bdt === 'participantGroupType'
    );
    expect(gtField?.label).toBe('דרגת תרומה');
    expect(entryGtField?.label).toBe('דרגת תרומה');
  });

  it('caches TenantContext and refreshes immediately after invalidateTenantContext', async () => {
    const ctx1 = await getTenantContext(tenantId);
    expect(ctx1!.terminology.Participant.plural).toBe('תורמים');

    await TenantModel.findByIdAndUpdate(tenantId, {
      $set: {
        'ontology.terminology.Participant': {
          singular: 'שותף',
          plural: 'שותפים',
        },
      },
    });

    // Cached before invalidation
    const cached = await getTenantContext(tenantId);
    expect(cached!.terminology.Participant.plural).toBe('תורמים');

    invalidateTenantContext(tenantId);
    const refreshed = await getTenantContext(tenantId);
    expect(refreshed!.terminology.Participant.plural).toBe('שותפים');
  });

  it('rejects unmapped fields, hidden fields, and disallowed operators', async () => {
    const ctx = (await getTenantContext(tenantId))!;

    // Unmapped internal field (barcode)
    expect(() =>
      translateSemanticFilters(
        'Participant',
        [{ bdt: 'barcode', op: 'eq', value: 'BC-1' }],
        ctx
      )
    ).toThrow(OntologyResolutionError);

    // Hidden field on Participant
    expect(() =>
      translateSemanticFilters(
        'Participant',
        [{ bdt: 'phone', op: 'eq', value: '0501234567' }],
        ctx
      )
    ).toThrow(OntologyResolutionError);

    // Mirrored hidden field on Entry
    expect(() =>
      translateSemanticFilters(
        'Entry',
        [{ bdt: 'participantPhone', op: 'contains', value: '050' }],
        ctx
      )
    ).toThrow(OntologyResolutionError);

    // Disallowed operator on date field
    expect(() =>
      translateSemanticFilters(
        'Entry',
        [{ bdt: 'entryTime', op: 'contains', value: '2026' }],
        ctx
      )
    ).toThrow(OntologyResolutionError);

    // Invalid ISO date string
    expect(() =>
      translateSemanticFilters(
        'Entry',
        [{ bdt: 'entryTime', op: 'gte', value: 'not-a-date' }],
        ctx
      )
    ).toThrow(OntologyResolutionError);

    // Invalid enum for scanMethod
    expect(() =>
      translateSemanticFilters(
        'Entry',
        [{ bdt: 'scanMethod', op: 'eq', value: 'rfid' }],
        ctx
      )
    ).toThrow(OntologyResolutionError);
  });

  it('translates dates, ObjectIds, escaped regex, multi-word fullName, and groupType label aliases', async () => {
    const ctx = (await getTenantContext(tenantId))!;
    const validId = new mongoose.Types.ObjectId().toString();

    const translatedEntry = translateSemanticFilters(
      'Entry',
      [
        { bdt: 'eventId', op: 'eq', value: validId },
        { bdt: 'entryTime', op: 'gte', value: '2026-09-20T18:00:00Z' },
        { bdt: 'eventName', op: 'contains', value: 'ערב (VIP).*' },
        { bdt: 'participantGroupType', op: 'eq', value: 'תורם VIP' },
      ],
      ctx
    );

    expect(translatedEntry.preLookup).toHaveLength(2);
    expect(translatedEntry.preLookup[0].eventId).toBeInstanceOf(
      mongoose.Types.ObjectId
    );
    expect(translatedEntry.preLookup[1]).toEqual({
      entryTime: { $gte: new Date('2026-09-20T18:00:00Z') },
    });

    expect(translatedEntry.postLookup).toHaveLength(2);
    expect(translatedEntry.postLookup[0]).toEqual({
      '_event.name': {
        $regex: escapeRegex('ערב (VIP).*'),
        $options: 'i',
      },
    });
    expect(translatedEntry.postLookup[1]).toEqual({
      '_participant.groupType': { $in: ['vip', 'תורם VIP'] },
    });

    // Multi-word fullName search on Participant
    const translatedParticipant = translateSemanticFilters(
      'Participant',
      [{ bdt: 'fullName', op: 'contains', value: 'דוד כהן' }],
      ctx
    );
    expect(translatedParticipant.preLookup).toEqual([
      {
        $and: [
          {
            $or: [
              { name: { $regex: 'דוד', $options: 'i' } },
              { family: { $regex: 'דוד', $options: 'i' } },
            ],
          },
          {
            $or: [
              { name: { $regex: 'כהן', $options: 'i' } },
              { family: { $regex: 'כהן', $options: 'i' } },
            ],
          },
        ],
      },
    ]);
  });

  it('normalizes documents to exposed BDTs only and strips internal/hidden fields', async () => {
    const ctx = (await getTenantContext(tenantId))!;
    const id = new mongoose.Types.ObjectId();

    const normalized = normalizeDocument(
      'Participant',
      {
        _id: id,
        tenantId: new mongoose.Types.ObjectId(),
        name: 'דוד',
        family: 'כהן',
        phone: '0509999999',
        city: 'ירושלים',
        groupType: 'vip',
        isApproved: true,
        barcode: 'SECRET-BARCODE',
        __v: 0,
        createdAt: new Date('2026-09-01T10:00:00Z'),
      },
      ctx
    );

    expect(normalized).toEqual({
      id: id.toString(),
      fullName: 'דוד כהן',
      firstName: 'דוד',
      lastName: 'כהן',
      city: 'ירושלים',
      groupType: 'vip',
      groupTypeLabel: 'תורם VIP',
      isApproved: true,
      createdAt: '2026-09-01T10:00:00.000Z',
    });
    expect(normalized).not.toHaveProperty('phone');
    expect(normalized).not.toHaveProperty('barcode');
    expect(normalized).not.toHaveProperty('tenantId');
    expect(normalized).not.toHaveProperty('_id');
  });
});
