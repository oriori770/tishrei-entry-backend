import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { TenantModel, TenantDocument } from '../models/Tenant';
import { UserRole } from '../types';

export interface TenantRequest extends Request {
  user?: any;
  tenantId?: mongoose.Types.ObjectId;
  tenant?: TenantDocument;
}

/**
 * Resolves and enforces the active Tenant context for every authenticated request.
 * - For Admin / Scanner: ALWAYS derived strictly from req.user.tenantId (ignores headers/body/query).
 * - For SuperAdmin: honors optional `X-Tenant-Id` header (ObjectId or slug), otherwise falls back
 *   to req.user.tenantId or the earliest active tenant.
 */
export const resolveTenantContext = async (
  req: TenantRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'נדרש אימות' });
      return;
    }

    if (req.user.role === UserRole.SuperAdmin) {
      const headerTenant = req.headers['x-tenant-id'];
      const rawHeader = Array.isArray(headerTenant)
        ? headerTenant[0]?.trim()
        : typeof headerTenant === 'string'
        ? headerTenant.trim()
        : '';

      let tenant: TenantDocument | null = null;

      if (rawHeader) {
        if (mongoose.Types.ObjectId.isValid(rawHeader)) {
          tenant = await TenantModel.findById(rawHeader);
        }
        if (!tenant) {
          tenant = await TenantModel.findOne({ slug: rawHeader.toLowerCase() });
        }
        if (!tenant) {
          res.status(404).json({
            success: false,
            error: 'הארגון המבוקש לא נמצא',
          });
          return;
        }
      } else if (req.user.tenantId) {
        tenant = await TenantModel.findById(req.user.tenantId);
      } else {
        tenant = await TenantModel.findOne({ isActive: true }).sort({ createdAt: 1 });
        if (!tenant) {
          tenant = await TenantModel.findOne({}).sort({ createdAt: 1 });
        }
      }

      if (!tenant) {
        res.status(400).json({
          success: false,
          error: 'לא נמצא ארגון פעיל במערכת. יש ליצור ארגון תחילה.',
        });
        return;
      }

      req.tenantId = tenant._id as mongoose.Types.ObjectId;
      req.tenant = tenant;
      next();
      return;
    }

    // Non-SuperAdmin users MUST belong to an active tenant — never accept tenant overrides from client
    if (!req.user.tenantId) {
      res.status(403).json({
        success: false,
        error: 'המשתמש אינו משויך לארגון. אנא צור קשר עם מנהל המערכת.',
      });
      return;
    }

    const tenant = await TenantModel.findById(req.user.tenantId);
    if (!tenant || !tenant.isActive) {
      res.status(403).json({
        success: false,
        error: 'הארגון אינו פעיל או לא נמצא',
      });
      return;
    }

    req.tenantId = tenant._id as mongoose.Types.ObjectId;
    req.tenant = tenant;
    next();
  } catch (error) {
    console.error('Resolve tenant context error:', error);
    res.status(500).json({
      success: false,
      error: 'שגיאה בזיהוי הקשר הארגון',
    });
  }
};
