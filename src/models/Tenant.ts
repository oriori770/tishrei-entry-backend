import mongoose, { Schema, Document } from 'mongoose';
import {
  TenantBranding,
  TenantGroupType,
  TenantCategory,
  TenantSettings,
  TenantOntology,
} from '../types';

export interface TenantDocument extends Document {
  slug: string;
  name: string;
  description?: string;
  branding: TenantBranding;
  groupTypes: TenantGroupType[];
  categories: TenantCategory[];
  settings: TenantSettings;
  ontology?: TenantOntology;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export const DEFAULT_TENANT_CATEGORIES: TenantCategory[] = [
  {
    key: 'lecture',
    display_name: 'הרצאה / שיעור',
    description: 'שיעורים, הרצאות, סדנאות ולימוד',
    icon: 'menu_book',
    is_active: true,
  },
  {
    key: 'gathering',
    display_name: 'מפגש / התוועדות',
    description: 'מפגשים קהילתיים, התוועדויות וערבי גיבוש',
    icon: 'celebration',
    is_active: true,
  },
  {
    key: 'sports',
    display_name: 'ספורט ופעילות',
    description: 'טורנירים, משחקים, אימונים ופעילות ספורטיבית',
    icon: 'sports_soccer',
    is_active: true,
  },
  {
    key: 'social',
    display_name: 'פעילות חברתית',
    description: 'טיולים, ערבי הווי, חגים ואירועים חברתיים',
    icon: 'groups',
    is_active: true,
  },
  {
    key: 'other',
    display_name: 'אירוע כללי / אחר',
    description: 'אירועים שלא שייכים לאחת הקטגוריות הקודמות',
    icon: 'event',
    is_active: true,
  },
];

export const LEGACY_TISHREI_CATEGORIES: TenantCategory[] = [
  {
    key: 'football',
    display_name: 'טורניר כדורגל',
    description: 'משחקי כדורגל, קט-רגל, ספורט וטורנירים',
    icon: 'sports_soccer',
    is_active: true,
  },
  {
    key: 'torah_lecture',
    display_name: 'שיעור תורה',
    description: 'שיעורי גמרא, הלכה, מאמרים ולימוד',
    icon: 'menu_book',
    is_active: true,
  },
  {
    key: 'farbrengen',
    display_name: 'התוועדות חסידית',
    description: 'התוועדויות, ימי דפגרא, מלווה מלכה',
    icon: 'celebration',
    is_active: true,
  },
  {
    key: 'prayer',
    display_name: 'תפילה במניין',
    description: 'תפילת שחרית, מנחה, מעריב, ותיקין',
    icon: 'synagogue',
    is_active: true,
  },
  {
    key: 'social_gathering',
    display_name: 'פעילות חברתית',
    description: 'על האש, טיולים, ימי גיבוש',
    icon: 'groups',
    is_active: true,
  },
  {
    key: 'other',
    display_name: 'אירוע כללי / אחר',
    description: 'אירועים שלא שייכים לאחת הקטגוריות הקודמות',
    icon: 'event',
    is_active: true,
  },
];

export const DEFAULT_GENERIC_GROUP_TYPES: TenantGroupType[] = [
  { key: 'regular', label: 'משתתף רגיל', isActive: true },
  { key: 'vip', label: 'VIP', isActive: true },
  { key: 'guest', label: 'אורח', isActive: true },
  { key: 'staff', label: 'צוות', isActive: true },
];

export const LEGACY_TISHREI_GROUP_TYPES: TenantGroupType[] = [
  { key: 'high_school_full', label: 'תיכון תכניות חודש מלא', isActive: true },
  { key: 'high_school_partial', label: 'חודש חלקי (אחרי יוכ"פ)', isActive: true },
  { key: 'apartment_plus', label: 'דירה + תכניות', isActive: true },
  { key: 'seminar_full', label: 'סמינר - תכניות חודש מלא', isActive: true },
  { key: 'seminar_after_yom', label: 'סמינר - תכניות אחרי יוכ"פ', isActive: true },
  { key: 'women', label: 'נשים', isActive: true },
];

const tenantGroupTypeSchema = new Schema<TenantGroupType>(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    isActive: { type: Boolean, default: true },
  },
  { _id: false }
);

const tenantCategorySchema = new Schema<TenantCategory>(
  {
    key: { type: String, required: true, trim: true },
    display_name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },
    icon: { type: String, default: 'event', trim: true },
    is_active: { type: Boolean, default: true },
  },
  { _id: false }
);

const entityTerminologySchema = new Schema(
  {
    singular: { type: String, trim: true, maxlength: 60 },
    plural: { type: String, trim: true, maxlength: 60 },
  },
  { _id: false }
);

const tenantOntologySchema = new Schema<TenantOntology>(
  {
    terminology: {
      Participant: { type: entityTerminologySchema, default: undefined },
      Entry: { type: entityTerminologySchema, default: undefined },
      Event: { type: entityTerminologySchema, default: undefined },
    },
    fieldLabels: {
      type: Map,
      of: { type: String, trim: true, maxlength: 80 },
      default: undefined,
    },
    hiddenFields: {
      type: [{ type: String, trim: true, maxlength: 80 }],
      default: undefined,
    },
    policies: {
      type: [{ type: String, trim: true, maxlength: 300 }],
      validate: {
        validator: (arr: string[] | undefined) => !arr || arr.length <= 20,
        message: 'ניתן להגדיר עד 20 כללי מדיניות לארגון',
      },
      default: undefined,
    },
  },
  { _id: false }
);

const tenantSchema = new Schema<TenantDocument>(
  {
    slug: {
      type: String,
      required: [true, 'מזהה ארגון (slug) הוא שדה חובה'],
      unique: true,
      trim: true,
      lowercase: true,
      match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'מזהה ארגון יכול להכיל אותיות באנגלית קטנות, ספרות ומקף בלבד'],
    },
    name: {
      type: String,
      required: [true, 'שם הארגון הוא שדה חובה'],
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    branding: {
      logoText: { type: String, trim: true, default: '' },
      logoSubtext: { type: String, trim: true, default: 'ניהול רישום וכניסות' },
      logoUrl: { type: String, trim: true, default: '' },
      primaryColor: { type: String, trim: true, default: 'default' },
      contactEmail: { type: String, trim: true, default: '' },
      contactPhone: { type: String, trim: true, default: '' },
      website: { type: String, trim: true, default: '' },
    },
    groupTypes: {
      type: [tenantGroupTypeSchema],
      default: () => DEFAULT_GENERIC_GROUP_TYPES.map((g) => ({ ...g })),
    },
    categories: {
      type: [tenantCategorySchema],
      default: () => DEFAULT_TENANT_CATEGORIES.map((c) => ({ ...c })),
    },
    settings: {
      requireParticipantApproval: { type: Boolean, default: false },
      allowManualEntry: { type: Boolean, default: true },
    },
    ontology: {
      type: tenantOntologySchema,
      default: undefined,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

tenantSchema.index({ isActive: 1 });

tenantSchema.pre('save', function () {
  if (!this.branding) {
    this.branding = {
      logoText: this.name,
      logoSubtext: 'ניהול רישום וכניסות',
      primaryColor: 'default',
    };
  } else if (!this.branding.logoText) {
    this.branding.logoText = this.name;
  }
});

export const TenantModel = mongoose.model<TenantDocument>('Tenant', tenantSchema);
