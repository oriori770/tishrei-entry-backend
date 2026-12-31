import { Response } from 'express';
import mongoose from 'mongoose';
import {
  TenantModel,
  DEFAULT_GENERIC_GROUP_TYPES,
  DEFAULT_TENANT_CATEGORIES,
} from '../models/Tenant';
import { UserModel } from '../models/User';
import { EventModel } from '../models/Event';
import { ParticipantModel } from '../models/Participant';
import { EntryModel } from '../models/Entry';
import { UserRole } from '../types';
import { TenantRequest } from '../middleware/tenant';
import { invalidateTenantContext } from '../mcp/ontology/contextLoader';

const sanitizeSlug = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

// GET /api/tenants/current — returns active tenant for the authenticated user (or selected tenant for SuperAdmin)
export const getCurrentTenant = async (
  req: TenantRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.tenant) {
      res.status(404).json({ success: false, error: 'ארגון לא נמצא' });
      return;
    }

    res.status(200).json({
      success: true,
      data: req.tenant,
    });
  } catch (error) {
    console.error('Get current tenant error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// PATCH /api/tenants/current — allows Admin (or SuperAdmin in context) to update their tenant's branding, groupTypes, categories, settings
export const updateCurrentTenant = async (
  req: TenantRequest,
  res: Response
): Promise<void> => {
  try {
    if (!req.tenantId) {
      res.status(400).json({ success: false, error: 'הקשר ארגון חסר' });
      return;
    }

    const allowedFields = [
      'name',
      'description',
      'branding',
      'groupTypes',
      'categories',
      'settings',
      'ontology',
    ] as const;

    const updatePayload: Record<string, any> = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updatePayload[field] = req.body[field];
      }
    }

    if (
      Array.isArray(updatePayload.groupTypes) &&
      updatePayload.groupTypes.length === 0
    ) {
      res.status(400).json({
        success: false,
        error: 'חייב להיות לפחות סוג קבוצה אחד בארגון',
      });
      return;
    }

    if (
      Array.isArray(updatePayload.categories) &&
      updatePayload.categories.length === 0
    ) {
      res.status(400).json({
        success: false,
        error: 'חייבת להיות לפחות קטגוריית אירוע אחת בארגון',
      });
      return;
    }

    const updated = await TenantModel.findByIdAndUpdate(
      req.tenantId,
      { $set: updatePayload },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      res.status(404).json({ success: false, error: 'ארגון לא נמצא' });
      return;
    }

    invalidateTenantContext(req.tenantId.toString());

    res.status(200).json({
      success: true,
      data: updated,
      message: 'הגדרות הארגון עודכנו בהצלחה',
    });
  } catch (error: any) {
    console.error('Update current tenant error:', error);
    if (error.name === 'ValidationError') {
      const errors = Object.values(error.errors).map((err: any) => err.message);
      res.status(400).json({ success: false, error: errors.join(', ') });
      return;
    }
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// GET /api/tenants — SuperAdmin only: list all tenants with summary counts
export const listTenants = async (
  _req: TenantRequest,
  res: Response
): Promise<void> => {
  try {
    const tenants = await TenantModel.find({}).sort({ createdAt: 1 }).lean();

    const [userCounts, eventCounts, participantCounts, entryCounts] =
      await Promise.all([
        UserModel.aggregate([
          { $match: { tenantId: { $ne: null } } },
          { $group: { _id: '$tenantId', count: { $sum: 1 } } },
        ]),
        EventModel.aggregate([
          { $group: { _id: '$tenantId', count: { $sum: 1 } } },
        ]),
        ParticipantModel.aggregate([
          { $group: { _id: '$tenantId', count: { $sum: 1 } } },
        ]),
        EntryModel.aggregate([
          { $group: { _id: '$tenantId', count: { $sum: 1 } } },
        ]),
      ]);

    const toMap = (arr: Array<{ _id: any; count: number }>) => {
      const m = new Map<string, number>();
      for (const item of arr) {
        if (item._id) m.set(item._id.toString(), item.count);
      }
      return m;
    };

    const uMap = toMap(userCounts);
    const eMap = toMap(eventCounts);
    const pMap = toMap(participantCounts);
    const enMap = toMap(entryCounts);

    const enriched = tenants.map((t: any) => {
      const id = t._id.toString();
      return {
        ...t,
        stats: {
          usersCount: uMap.get(id) || 0,
          eventsCount: eMap.get(id) || 0,
          participantsCount: pMap.get(id) || 0,
          entriesCount: enMap.get(id) || 0,
        },
      };
    });

    res.status(200).json({
      success: true,
      data: enriched,
    });
  } catch (error) {
    console.error('List tenants error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// GET /api/tenants/:id — SuperAdmin only
export const getTenantById = async (
  req: TenantRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'מזהה ארגון לא תקין' });
      return;
    }

    const tenant = await TenantModel.findById(id);
    if (!tenant) {
      res.status(404).json({ success: false, error: 'ארגון לא נמצא' });
      return;
    }

    res.status(200).json({ success: true, data: tenant });
  } catch (error) {
    console.error('Get tenant by ID error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// POST /api/tenants — SuperAdmin only: create new tenant (+ optional initial Admin user)
export const createTenant = async (
  req: TenantRequest,
  res: Response
): Promise<void> => {
  try {
    const {
      name,
      slug,
      description,
      branding,
      groupTypes,
      categories,
      settings,
      initialAdmin,
    } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ success: false, error: 'שם הארגון הוא שדה חובה' });
      return;
    }

    const normalizedSlug = sanitizeSlug(slug || '');
    if (!normalizedSlug) {
      res.status(400).json({
        success: false,
        error: 'מזהה ארגון (slug) באנגלית הוא שדה חובה (למשל: my-org)',
      });
      return;
    }

    const existingTenant = await TenantModel.findOne({ slug: normalizedSlug });
    if (existingTenant) {
      res.status(409).json({
        success: false,
        error: `ארגון עם המזהה "${normalizedSlug}" כבר קיים במערכת`,
      });
      return;
    }

    // Validate initialAdmin before creating tenant so we avoid partial creation
    if (initialAdmin) {
      const { username, password, name: adminName } = initialAdmin;
      if (!username || !password || !adminName) {
        res.status(400).json({
          success: false,
          error: 'ליצירת מנהל ראשוני נדרשים שם משתמש, סיסמה ושם מלא',
        });
        return;
      }
      if (String(password).length < 6) {
        res.status(400).json({
          success: false,
          error: 'סיסמת המנהל חייבת להיות לפחות 6 תווים',
        });
        return;
      }
      const existingUser = await UserModel.findOne({
        username: String(username).trim().toLowerCase(),
      });
      if (existingUser) {
        res.status(409).json({
          success: false,
          error: `שם המשתמש "${username}" כבר קיים במערכת`,
        });
        return;
      }
    }

    const tenant = await TenantModel.create({
      slug: normalizedSlug,
      name: name.trim(),
      description: description?.trim() || '',
      branding: {
        logoText: branding?.logoText?.trim() || name.trim(),
        logoSubtext: branding?.logoSubtext?.trim() || 'ניהול רישום וכניסות',
        logoUrl: branding?.logoUrl?.trim() || '',
        primaryColor: branding?.primaryColor || 'default',
        contactEmail: branding?.contactEmail?.trim() || '',
        contactPhone: branding?.contactPhone?.trim() || '',
        website: branding?.website?.trim() || '',
      },
      groupTypes:
        Array.isArray(groupTypes) && groupTypes.length > 0
          ? groupTypes
          : DEFAULT_GENERIC_GROUP_TYPES.map((g) => ({ ...g })),
      categories:
        Array.isArray(categories) && categories.length > 0
          ? categories
          : DEFAULT_TENANT_CATEGORIES.map((c) => ({ ...c })),
      settings: {
        requireParticipantApproval: Boolean(
          settings?.requireParticipantApproval
        ),
        allowManualEntry:
          settings?.allowManualEntry !== undefined
            ? Boolean(settings.allowManualEntry)
            : true,
      },
      isActive: true,
    });

    let createdAdmin: any = null;
    if (initialAdmin) {
      const adminUser = new UserModel({
        tenantId: tenant._id,
        username: String(initialAdmin.username).trim().toLowerCase(),
        password: String(initialAdmin.password),
        name: String(initialAdmin.name).trim(),
        email: initialAdmin.email?.trim()?.toLowerCase() || undefined,
        role: UserRole.Admin,
        isActive: true,
      });
      await adminUser.save();
      createdAdmin = adminUser.toObject();
      delete createdAdmin.password;
    }

    res.status(201).json({
      success: true,
      data: {
        tenant,
        initialAdmin: createdAdmin,
      },
      message: 'הארגון נוצר בהצלחה',
    });
  } catch (error: any) {
    console.error('Create tenant error:', error);
    if (error.code === 11000) {
      res.status(409).json({
        success: false,
        error: 'מזהה ארגון או שם משתמש זה כבר קיים במערכת',
      });
      return;
    }
    if (error.name === 'ValidationError') {
      const errors = Object.values(error.errors).map((err: any) => err.message);
      res.status(400).json({ success: false, error: errors.join(', ') });
      return;
    }
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// PUT /api/tenants/:id — SuperAdmin only
export const updateTenant = async (
  req: TenantRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'מזהה ארגון לא תקין' });
      return;
    }

    const updatePayload = { ...req.body };
    delete updatePayload._id;
    if (updatePayload.slug !== undefined) {
      updatePayload.slug = sanitizeSlug(updatePayload.slug);
    }

    const updated = await TenantModel.findByIdAndUpdate(
      id,
      { $set: updatePayload },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      res.status(404).json({ success: false, error: 'ארגון לא נמצא' });
      return;
    }

    invalidateTenantContext(id);

    res.status(200).json({
      success: true,
      data: updated,
      message: 'הארגון עודכן בהצלחה',
    });
  } catch (error: any) {
    console.error('Update tenant error:', error);
    if (error.code === 11000) {
      res.status(409).json({ success: false, error: 'מזהה ארגון זה כבר קיים' });
      return;
    }
    if (error.name === 'ValidationError') {
      const errors = Object.values(error.errors).map((err: any) => err.message);
      res.status(400).json({ success: false, error: errors.join(', ') });
      return;
    }
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};

// PATCH /api/tenants/:id/toggle-status — SuperAdmin only
export const toggleTenantStatus = async (
  req: TenantRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'מזהה ארגון לא תקין' });
      return;
    }

    const tenant = await TenantModel.findById(id);
    if (!tenant) {
      res.status(404).json({ success: false, error: 'ארגון לא נמצא' });
      return;
    }

    tenant.isActive = !tenant.isActive;
    await tenant.save();

    invalidateTenantContext(id);

    res.status(200).json({
      success: true,
      data: tenant,
      message: `הארגון ${tenant.isActive ? 'הופעל' : 'הושבת'} בהצלחה`,
    });
  } catch (error) {
    console.error('Toggle tenant status error:', error);
    res.status(500).json({ success: false, error: 'שגיאה בשרת' });
  }
};
