import { TenantModel, TenantDocument } from '../../models/Tenant';

export async function createTestTenant(
  overrides: Partial<{ slug: string; name: string; isActive: boolean }> = {}
): Promise<TenantDocument> {
  const slug =
    overrides.slug ||
    `test-org-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  return TenantModel.create({
    slug,
    name: overrides.name || 'ארגון בדיקה',
    isActive: overrides.isActive ?? true,
  });
}
