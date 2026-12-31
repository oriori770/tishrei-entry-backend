import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../config/database';
import {
  TenantModel,
  LEGACY_TISHREI_CATEGORIES,
  LEGACY_TISHREI_GROUP_TYPES,
  TenantDocument,
} from '../models/Tenant';
import { UserModel } from '../models/User';
import { ParticipantModel } from '../models/Participant';
import { EventModel } from '../models/Event';
import { EntryModel } from '../models/Entry';
import { UserRole } from '../types';

export const DEFAULT_LEGACY_TENANT_SLUG = 'achot-tishrei';

async function dropLegacyIndexIfExists(
  collection: mongoose.Collection,
  indexName: string
): Promise<void> {
  try {
    const exists = await collection.indexExists(indexName);
    if (exists) {
      await collection.dropIndex(indexName);
      console.log(`🔧 הוסר אינדקס ישן: ${collection.collectionName}.${indexName}`);
    }
  } catch (err: any) {
    // Ignore NamespaceNotFound / IndexNotFound when collection does not exist yet
    if (err?.codeName !== 'NamespaceNotFound' && err?.codeName !== 'IndexNotFound') {
      console.warn(`⚠️ לא ניתן היה להסיר אינדקס ${collection.collectionName}.${indexName}:`, err?.message || err);
    }
  }
}

/**
 * Idempotent migration that ensures a default Tenant exists, assigns tenantId
 * to any legacy single-tenant records (users, participants, events, entries),
 * and upgrades legacy unique indexes to compound per-tenant indexes.
 */
export async function ensureMultiTenantMigration(): Promise<TenantDocument> {
  // 1. Find or create default tenant
  let defaultTenant = await TenantModel.findOne({ slug: DEFAULT_LEGACY_TENANT_SLUG });

  if (!defaultTenant) {
    // Check if legacy tenant_configs collection has custom categories for 'default'
    let legacyCategories = LEGACY_TISHREI_CATEGORIES.map((c) => ({ ...c }));
    try {
      const db = mongoose.connection.db;
      if (db) {
        const legacyConfig = await db
          .collection('tenant_configs')
          .findOne({ group_id: 'default' });
        if (legacyConfig && Array.isArray(legacyConfig.categories) && legacyConfig.categories.length > 0) {
          legacyCategories = legacyConfig.categories.map((c: any) => ({
            key: String(c.key),
            display_name: String(c.display_name || c.key),
            description: String(c.description || ''),
            icon: c.icon ? String(c.icon) : 'event',
            is_active: c.is_active !== false,
          }));
        }
      }
    } catch {
      // Fall back to LEGACY_TISHREI_CATEGORIES
    }

    defaultTenant = await TenantModel.create({
      slug: DEFAULT_LEGACY_TENANT_SLUG,
      name: 'אחות התמימים',
      description: 'ארגון ברירת מחדל — מערכת ניהול רישום וכניסות',
      branding: {
        logoText: 'אחות התמימים',
        logoSubtext: 'ניהול רישום לתשרי',
        logoUrl: '',
        primaryColor: 'default',
        contactEmail: 'achot770@gmail.com',
        contactPhone: '0585887707',
        website: 'https://achot.org/',
      },
      groupTypes: LEGACY_TISHREI_GROUP_TYPES.map((g) => ({ ...g })),
      categories: legacyCategories,
      settings: {
        requireParticipantApproval: false,
        allowManualEntry: true,
      },
      isActive: true,
    });
    console.log(`🏢 נוצר ארגון ברירת מחדל: "${defaultTenant.name}" (${defaultTenant.slug})`);
  }

  const tenantId = defaultTenant._id;

  // 2. Drop legacy global unique indexes before backfilling / creating compound indexes
  await dropLegacyIndexIfExists(ParticipantModel.collection, 'phone_1');
  await dropLegacyIndexIfExists(EntryModel.collection, 'participantId_1_eventId_1');

  // 3. Assign tenantId to legacy non-superadmin users missing tenantId
  const userRes = await UserModel.updateMany(
    {
      role: { $ne: UserRole.SuperAdmin },
      $or: [{ tenantId: { $exists: false } }, { tenantId: null }],
    },
    { $set: { tenantId } }
  );

  // 4. Assign tenantId to legacy participants, events, entries
  const participantRes = await ParticipantModel.updateMany(
    { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] },
    { $set: { tenantId } }
  );

  const eventRes = await EventModel.updateMany(
    { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] },
    { $set: { tenantId, group_id: tenantId.toString() } }
  );

  const entryRes = await EntryModel.updateMany(
    { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] },
    { $set: { tenantId } }
  );

  const totalMigrated =
    (userRes.modifiedCount || 0) +
    (participantRes.modifiedCount || 0) +
    (eventRes.modifiedCount || 0) +
    (entryRes.modifiedCount || 0);

  if (totalMigrated > 0) {
    console.log(
      `✅ מיגרציית Multi-Tenant הושלמה: ${userRes.modifiedCount} משתמשים, ${participantRes.modifiedCount} משתתפים, ${eventRes.modifiedCount} אירועים, ${entryRes.modifiedCount} כניסות שויכו ל-"${defaultTenant.slug}".`
    );
  }

  // 5. Ensure updated Mongoose indexes exist
  await Promise.all([
    TenantModel.syncIndexes().catch(() => {}),
    ParticipantModel.createIndexes().catch(() => {}),
    EventModel.createIndexes().catch(() => {}),
    EntryModel.createIndexes().catch(() => {}),
  ]);

  return defaultTenant;
}

async function main() {
  try {
    await connectDB();
    await ensureMultiTenantMigration();
  } catch (error) {
    console.error('❌ שגיאה במיגרציית Multi-Tenant:', error);
    process.exit(1);
  } finally {
    await disconnectDB();
    process.exit(0);
  }
}

if (require.main === module) {
  main();
}
