import dotenv from 'dotenv';
dotenv.config();

import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../config/database';
import { UserModel } from '../models/User';
import { EventModel } from '../models/Event';
import { ParticipantModel } from '../models/Participant';
import { EntryModel } from '../models/Entry';
import {
  TenantModel,
  DEFAULT_GENERIC_GROUP_TYPES,
  DEFAULT_TENANT_CATEGORIES,
} from '../models/Tenant';
import { ensureMultiTenantMigration } from '../scripts/migrateToMultiTenant';
import { UserRole, GroupType } from '../types';
import { recommendationClient } from '../services/recommendationClient';

/**
 * מנהלים (Admins)
 */
const MANAGERS_DATA = [
  { username: 'witzenhandler', name: 'מושקי ויצהנדלר' },
  { username: 'yarel', name: 'אילה יראל' },
  { username: 'blili', name: 'חני בלילי' },
  { username: 'benisti', name: 'מושקא בניסטי' },
  { username: 'lalum', name: 'אלונה ללום' },
  { username: 'lerner', name: 'גאולה לרנר' },
  { username: 'achotshri', name: 'מוקד אחותשרי' },
  { username: 'chani_levy', name: 'חני לוי - רכזת תכניות' },
  { username: 'rivka_k', name: 'רבקה קעניג - אחראית כניסות' },
];

/**
 * עמדות סריקה / סורקים (Scanners)
 */
const SCANNERS_DATA = [
  { username: 'scanner', name: 'סורק ראשי' },
  { username: 'scanner_main', name: 'עמדת סריקה - שער ראשי' },
  { username: 'scanner_side', name: 'עמדת סריקה - שער צדדי' },
  { username: 'scanner_hall', name: 'עמדת סריקה - לובי אולם' },
  { username: 'scanner_mobile', name: 'סורק נייד - אחראית שטח' },
];

/**
 * מאגר שמות פרטיים ומשפחה למשתתפות
 */
const FIRST_NAMES = [
  'חיה מושקא', 'רבקה', 'שרה', 'דבורה לאה', 'מנוחה רחל', 'שטערנא שרה', 'פייגא',
  'ברכה', 'חנה רבקה', 'מרים', 'הודיה', 'תמר', 'שירה', 'מיכל', 'רחל', 'אסתר',
  'שפרה', 'עטרה', 'יהודית', 'לאה', 'צביה', 'רותי', 'בתיה', 'מלכה', 'נעמי',
  'הדסה', 'ציפורה', 'שולמית', 'גיטל', 'בת שבע', 'דינה', 'אהובה', 'ריבה',
  'חסידה', 'תהילה', 'אפרת', 'נחמה דינה', 'חיה רחל', 'יוכבד', 'חני', 'מירי',
  'אורלי', 'פנינה', 'יסכה', 'תהל', 'אודליה', 'גליה', 'צופיה', 'שרית', 'מוריה',
  'איילת השחר', 'כנרת', 'רננה', 'מוסיא', 'שמחה'
];

const LAST_NAMES = [
  'שניאורסון', 'קעניג', 'סגל', 'גולדשטיין', 'בליצקי', 'קליין', 'מנדלסון',
  'קפלן', 'גינזבורג', 'לוי', 'כהן', 'אלפרוביץ', 'וולף', 'פרידמן', 'אשכנזי',
  'בוטמן', 'רוזנבלום', 'ליפשיץ', 'סלונים', 'זילברשטרום', 'מילר', 'פישר',
  'רוזנברג', 'הלפרין', 'גרשוביץ', 'אקסלרוד', 'קמינצקי', 'מרוזוב', 'טייטלבוים',
  'שוורץ', 'קרסיק', 'דוכמן', 'לבקובסקי', 'רבינוביץ', 'וילהלם', 'גרוזמן',
  'ליברמן', 'פלדמן', 'ברקוביץ', 'בוקובזה', 'לרנר', 'ויסברג', 'כץ', 'שטרן',
  'אברמוביץ', 'דרוק', 'עזרא', 'סבג', 'בן שמעון', 'צור', 'מזרחי', 'ביטון',
  'אוחיון', 'שלום', 'אדרעי', 'ליפסקר', 'קרומבי', 'בלילי', 'בניסטי', 'הבלין'
];

const CITIES = [
  'ירושלים', 'כפר חב"ד', 'צפת', 'בני ברק', 'נתניה', 'נחל\'ה', 'לוד',
  'מגדל העמק', 'בית שמש', 'אשקלון', 'קריית גת', 'חיפה', 'אלעד', 'ביתר עילית',
  'רחובות', 'פתח תקווה', 'עפולה', 'קריית מלאכי', 'באר שבע'
];

const GROUP_TYPES = [
  GroupType.HighSchoolFullMonth,
  GroupType.HighSchoolPartialAfterYom,
  GroupType.ApartmentPlusPrograms,
  GroupType.SeminarFullMonth,
  GroupType.SeminarAfterYom,
  GroupType.Women,
];

interface SeedOptions {
  clearExisting?: boolean;
}

/**
 * פונקציית Seed מקיפה ליצירת כל נתוני המערכת
 */
export async function seedData(options: SeedOptions = { clearExisting: true }): Promise<void> {
  console.log('====================================================');
  console.log('🌱 מתחיל תהליך SEED מקיף עבור מערכת כניסות תשרי');
  console.log('====================================================\n');

  const defaultPassword = process.env.DEFAULT_USER_PASSWORD || '770770';
  const superAdminPassword = process.env.SUPER_ADMIN_PASSWORD || 'admin770';

  // Ensure default primary tenant exists (achot-tishrei)
  const primaryTenant = await ensureMultiTenantMigration();
  const primaryTenantId = primaryTenant._id;

  // Ensure secondary demo tenant exists for multi-tenant testing
  let demoTenant = await TenantModel.findOne({ slug: 'community-club' });
  if (!demoTenant) {
    demoTenant = await TenantModel.create({
      slug: 'community-club',
      name: 'מועדון קהילתי לדוגמה',
      description: 'ארגון דמו שני לבדיקת הפרדת נתונים במערכת רב-לקוחות',
      branding: {
        logoText: 'מועדון קהילתי',
        logoSubtext: 'מערכת אירועים וכניסות',
        primaryColor: 'blue',
      },
      groupTypes: DEFAULT_GENERIC_GROUP_TYPES.map((g) => ({ ...g })),
      categories: DEFAULT_TENANT_CATEGORIES.map((c) => ({ ...c })),
      settings: {
        requireParticipantApproval: false,
        allowManualEntry: true,
      },
      isActive: true,
    });
  }
  const demoTenantId = demoTenant._id;

  if (options.clearExisting) {
    console.log('🧹 [1/5] מנקה משתתפות, אירועים וכניסות קיימים (משתמשים ומנהלים קיימים נשמרים)...');
    await EntryModel.deleteMany({});
    await EventModel.deleteMany({});
    await ParticipantModel.deleteMany({});
    console.log('   ✅ מסד הנתונים נוקה בהצלחה (ללא מחיקת משתמשים קיימים).\n');
  }

  // --------------------------------------------------------------------------
  // 1. בדיקה / יצירת משתמשים (סופר-אדמין, מנהלים, סורקים)
  // --------------------------------------------------------------------------
  console.log('👥 [2/5] בודק משתמשים קיימים (מנהלים וסורקים)...');

  const existingManagersCount = await UserModel.countDocuments({
    role: { $in: [UserRole.Admin, UserRole.SuperAdmin] },
  });

  const createdManagers: any[] = [];
  if (existingManagersCount === 0) {
    const superAdminUsername = (process.env.SUPER_ADMIN_USERNAME || 'admin').trim().toLowerCase();
    const existingSuperAdmin = await UserModel.findOne({ username: superAdminUsername });
    if (!existingSuperAdmin) {
      const superAdmin = new UserModel({
        username: superAdminUsername,
        password: superAdminPassword,
        name: process.env.SUPER_ADMIN_NAME || 'מנהל ראשי - משרד',
        email: 'oriori770@gmail.com',
        role: UserRole.SuperAdmin,
        isActive: true,
      });
      await superAdmin.save();
    }

    for (const m of MANAGERS_DATA) {
      const existing = await UserModel.findOne({ username: m.username });
      if (!existing) {
        const user = new UserModel({
          tenantId: primaryTenantId,
          username: m.username,
          password: defaultPassword,
          name: m.name,
          email: `${m.username}@tishrei.org`,
          role: UserRole.Admin,
          isActive: true,
        });
        await user.save();
        createdManagers.push(user);
      }
    }
    console.log(`   ✅ לא נמצאו מנהלים קיימים — נוצרו מנהל ראשי ו-${createdManagers.length} מנהלים.`);
  } else {
    console.log(`   ⏭️ נמצאו כבר ${existingManagersCount} מנהלים במערכת — מדלג על יצירת מנהלים.`);
  }

  // Ensure demo tenant admin & scanner exist
  if (!(await UserModel.findOne({ username: 'demo_admin' }))) {
    await UserModel.create({
      tenantId: demoTenantId,
      username: 'demo_admin',
      password: defaultPassword,
      name: 'מנהל מועדון קהילתי',
      email: 'demo_admin@community.local',
      role: UserRole.Admin,
      isActive: true,
    });
  }
  if (!(await UserModel.findOne({ username: 'demo_scanner' }))) {
    await UserModel.create({
      tenantId: demoTenantId,
      username: 'demo_scanner',
      password: defaultPassword,
      name: 'סורק מועדון קהילתי',
      email: 'demo_scanner@community.local',
      role: UserRole.Scanner,
      isActive: true,
    });
  }

  // סורקים (נדרשים עבור שיוך כניסות)
  let availableScanners = await UserModel.find({ role: UserRole.Scanner, tenantId: primaryTenantId });
  const createdScanners: any[] = [];
  if (availableScanners.length === 0) {
    for (const s of SCANNERS_DATA) {
      const existing = await UserModel.findOne({ username: s.username });
      if (!existing) {
        const user = new UserModel({
          tenantId: primaryTenantId,
          username: s.username,
          password: defaultPassword,
          name: s.name,
          email: `${s.username}@tishrei.org`,
          role: UserRole.Scanner,
          isActive: true,
        });
        await user.save();
        createdScanners.push(user);
      }
    }
    availableScanners = await UserModel.find({ role: UserRole.Scanner, tenantId: primaryTenantId });
    console.log(`   ✅ נוצרו ${createdScanners.length} עמדות סריקה.\n`);
  } else {
    console.log(`   ⏭️ נמצאו כבר ${availableScanners.length} עמדות סריקה קיימות — משתמש בהן.\n`);
  }

  if (availableScanners.length === 0) {
    availableScanners = await UserModel.find({});
  }

  // --------------------------------------------------------------------------
  // 2. יצירת משתתפות (Participants)
  // --------------------------------------------------------------------------
  console.log('🎫 [3/5] יוצר משתתפות (תיכונים, סמינרים, דירות, נשים)...');

  const now = new Date();
  const earlyRegistrationDate = new Date(now.getTime() - 32 * 24 * 60 * 60 * 1000);   // נרשמו לפני 32 יום
  const initialRegistrationDate = new Date(now.getTime() - 18 * 24 * 60 * 60 * 1000); // נרשמו לפני 18 יום
  const lateRegistrationDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);     // נרשמו אחרי יום כיפור (לפני 7 ימים)

  type Persona =
    | 'morning_study'
    | 'farbrengen_evening'
    | 'celebration_night'
    | 'all_around_vip'
    | 'occasional';

  const participantsToInsert: any[] = [];
  const participantPersona = new Map<string, Persona>();
  const TOTAL_PARTICIPANTS = 500;

  for (let i = 0; i < TOTAL_PARTICIPANTS; i++) {
    const firstName = FIRST_NAMES[i % FIRST_NAMES.length];
    const lastName = LAST_NAMES[(i * 3 + 7) % LAST_NAMES.length];
    const city = CITIES[(i * 5 + 2) % CITIES.length];
    const barcodeNum = 10001 + i;
    const phoneNum = `05${i % 5}${7700000 + i}`;

    // חלוקת קבוצות וגלי רישום
    let groupType: GroupType;
    let regDate: Date;

    if (i < 130) {
      groupType = GroupType.HighSchoolFullMonth;
      regDate = i < 75 ? earlyRegistrationDate : initialRegistrationDate;
    } else if (i < 240) {
      groupType = GroupType.SeminarFullMonth;
      regDate = i < 180 ? earlyRegistrationDate : initialRegistrationDate;
    } else if (i < 330) {
      groupType = GroupType.ApartmentPlusPrograms;
      regDate = i < 280 ? earlyRegistrationDate : initialRegistrationDate;
    } else if (i < 410) {
      groupType = GroupType.Women;
      regDate = i < 370 ? earlyRegistrationDate : initialRegistrationDate;
    } else if (i < 460) {
      // גל רישום לאחר יום כיפור
      groupType = GroupType.HighSchoolPartialAfterYom;
      regDate = lateRegistrationDate;
    } else {
      // גל רישום לאחר יום כיפור סמינר
      groupType = GroupType.SeminarAfterYom;
      regDate = lateRegistrationDate;
    }

    // אישור כניסה - כמעט כולן מאושרות (חוץ מ-12 לאימות)
    const isApproved = i < TOTAL_PARTICIPANTS - 12;

    // שיוך פרופיל התנהגותי לצורך מערכת ההמלצות (העדפות שעה, קטגוריה ודייקנות)
    let persona: Persona;
    const pMod = i % 20;
    if (pMod < 5) persona = 'morning_study';
    else if (pMod < 10) persona = 'farbrengen_evening';
    else if (pMod < 14) persona = 'celebration_night';
    else if (pMod < 17) persona = 'all_around_vip';
    else persona = 'occasional';

    const participantId = new mongoose.Types.ObjectId();
    participantPersona.set(participantId.toString(), persona);

    participantsToInsert.push({
      _id: participantId,
      tenantId: primaryTenantId,
      name: firstName,
      family: lastName,
      barcode: barcodeNum.toString(),
      phone: phoneNum,
      city,
      groupType,
      isApproved,
      createdAt: regDate,
      updatedAt: regDate,
    });
  }

  // שימוש ב-insertMany ישיר עם הגדרת תאריכי createdAt מפורשים (חשוב לחישובי מטריקות נוכחות!)
  await ParticipantModel.collection.insertMany(participantsToInsert);
  console.log(`   ✅ נוצרו ${participantsToInsert.length} משתתפות עם ברקודים, טלפונים ייחודיים וסוגי קבוצות.\n`);

  // --------------------------------------------------------------------------
  // 3. יצירת אירועי תשרי (Events) מגוונים למערכת ההמלצות
  // --------------------------------------------------------------------------
  console.log('📅 [4/5] יוצר אירועי תשרי מגוונים (שעות שונות, ימים שונים וקטגוריות שונות)...');

  const daysOffsetAtTime = (daysOffset: number, hours: number, minutes = 0): Date => {
    const d = new Date(now);
    d.setDate(d.getDate() + daysOffset);
    d.setHours(hours, minutes, 0, 0);
    return d;
  };

  type EventCategoryTag =
    | 'shiur'
    | 'chassidut'
    | 'farbrengen'
    | 'rally'
    | 'simchat_beit_hashoeva'
    | 'banquet';

  const eventsConfig: Array<{
    name: string;
    date: Date;
    description: string;
    isActive: boolean;
    attendanceRate: number;
    tag: EventCategoryTag;
    timeBucket: 'morning_06_12' | 'afternoon_12_17' | 'evening_17_21' | 'night_21_06';
  }> = [
    // --- אירועי עבר (28 אירועים על פני חודש) ---
    {
      name: 'סדר חסידות בוקר - הכנה לימי הרצון',
      date: daysOffsetAtTime(-30, 9, 15),
      description: 'פתיחת לימוד החסידות בחברותות לאורחות המלך',
      isActive: true,
      attendanceRate: 0.44,
      tag: 'chassidut',
      timeBucket: 'morning_06_12',
    },
    {
      name: 'כינוס קליטה והיכרות - קבוצות חו"ל והארץ',
      date: daysOffsetAtTime(-29, 18, 0),
      description: 'כינוס קבלת פנים חם והסבר נהלים לכלל האורחות',
      isActive: true,
      attendanceRate: 0.79,
      tag: 'rally',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'שיעור צהריים - באתי לגני',
      date: daysOffsetAtTime(-28, 13, 45),
      description: 'שיעור עיוני במאמר באתי לגני באוהל הלימוד',
      isActive: true,
      attendanceRate: 0.47,
      tag: 'shiur',
      timeBucket: 'afternoon_12_17',
    },
    {
      name: 'התוועדות ח"י אלול - יום הולדת המאורות הגדולים',
      date: daysOffsetAtTime(-27, 20, 30),
      description: 'התוועדות חסידית סוחפת עם ניגונים וסיפורי חסידים',
      isActive: true,
      attendanceRate: 0.76,
      tag: 'farbrengen',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'סדר חסידות בוקר - אהבת ישראל',
      date: daysOffsetAtTime(-25, 10, 0),
      description: 'לימוד בוקר בפרק ל"ב בתניא ושיחות הקודש',
      isActive: true,
      attendanceRate: 0.42,
      tag: 'chassidut',
      timeBucket: 'morning_06_12',
    },
    {
      name: 'התוועדות לילה - כ"ה אלול בריאת העולם',
      date: daysOffsetAtTime(-24, 21, 30),
      description: 'התוועדות לילית מרוממת לקראת סיום השנה',
      isActive: true,
      attendanceRate: 0.68,
      tag: 'farbrengen',
      timeBucket: 'night_21_06',
    },
    {
      name: 'שיעור עיוני - קבלת המלכות',
      date: daysOffsetAtTime(-23, 15, 0),
      description: 'שיעור מעמיק בהכנה רוחנית לראש השנה',
      isActive: true,
      attendanceRate: 0.51,
      tag: 'shiur',
      timeBucket: 'afternoon_12_17',
    },
    {
      name: 'כינוס ענק - שבת סליחות',
      date: daysOffsetAtTime(-22, 19, 0),
      description: 'כינוס אחדות והתעוררות מרכזי באולם הגדול',
      isActive: true,
      attendanceRate: 0.82,
      tag: 'rally',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'סדר חסידות בוקר - פתיחת החודש',
      date: daysOffsetAtTime(-20, 9, 0),
      description: 'לימוד מאמר חסידות בחברותות באולם הלימודים המרכזי',
      isActive: true,
      attendanceRate: 0.48,
      tag: 'chassidut',
      timeBucket: 'morning_06_12',
    },
    {
      name: 'כינוס פתיחה חגיגי - אורחות המלך',
      date: daysOffsetAtTime(-19, 19, 30),
      description: 'כינוס פתיחה ענק לכל אורחות המלך באהל האירועים עם מופע מולטימדיה',
      isActive: true,
      attendanceRate: 0.84,
      tag: 'rally',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'שיעור עיוני בהלכות החג',
      date: daysOffsetAtTime(-17, 15, 30),
      description: 'שיעור מקיף ומרתק בנושא הלכות ומנהגי חודש תשרי',
      isActive: true,
      attendanceRate: 0.52,
      tag: 'shiur',
      timeBucket: 'afternoon_12_17',
    },
    {
      name: 'התוועדות פתיחה - א\' דסליחות',
      date: daysOffsetAtTime(-16, 20, 30),
      description: 'התוועדות חסידית מעוררת לקראת הימים הנוראים עם ניגונים',
      isActive: true,
      attendanceRate: 0.72,
      tag: 'farbrengen',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'סדר חסידות בוקר - הכנה לראש השנה',
      date: daysOffsetAtTime(-15, 10, 0),
      description: 'סדר לימוד בוקר במאמרי ראש השנה והעמקת ההתקשרות',
      isActive: true,
      attendanceRate: 0.45,
      tag: 'chassidut',
      timeBucket: 'morning_06_12',
    },
    {
      name: 'שיעור מיוחד בעבודת התפילה',
      date: daysOffsetAtTime(-13, 14, 0),
      description: 'שיעור מעמיק על כוונת התפילה וניגוני רבינו הזקן',
      isActive: true,
      attendanceRate: 0.56,
      tag: 'shiur',
      timeBucket: 'afternoon_12_17',
    },
    {
      name: 'התוועדות מרכזית - ו\' תשרי',
      date: daysOffsetAtTime(-12, 20, 0),
      description: 'התוועדות שנתית לכבוד יום ההילולא של הרבנית חנה נ"ע',
      isActive: true,
      attendanceRate: 0.76,
      tag: 'farbrengen',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'כינוס התעוררות - עשרת ימי תשובה',
      date: daysOffsetAtTime(-10, 18, 30),
      description: 'כינוס אחדות והתעוררות לכלל הקבוצות והתיכונים',
      isActive: true,
      attendanceRate: 0.78,
      tag: 'rally',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'סדר חסידות בוקר - עניינו של יום הכיפורים',
      date: daysOffsetAtTime(-9, 9, 30),
      description: 'לימוד שיחות ומאמרים לקראת היום הקדוש',
      isActive: true,
      attendanceRate: 0.50,
      tag: 'chassidut',
      timeBucket: 'morning_06_12',
    },
    {
      name: 'שיעור עיוני והכנה לקראת יום הקדוש',
      date: daysOffsetAtTime(-8, 16, 0),
      description: 'סדר ניגונים ושיעור הכנה לקראת יום הכיפורים באולם המרכזי',
      isActive: true,
      attendanceRate: 0.64,
      tag: 'shiur',
      timeBucket: 'afternoon_12_17',
    },
    {
      name: 'התוועדות מוצאי יום כיפור - שמחת גאולה',
      date: daysOffsetAtTime(-7, 21, 30),
      description: 'התוועדות לילה מרוממת בשמחה של מצווה וריקודים',
      isActive: true,
      attendanceRate: 0.74,
      tag: 'farbrengen',
      timeBucket: 'night_21_06',
    },
    {
      name: 'סדר לימוד בוקר - ארבעת המינים וחג הסוכות',
      date: daysOffsetAtTime(-5, 10, 30),
      description: 'שיעור וסדר חברותות על סוד ארבעת המינים ושמחת החג',
      isActive: true,
      attendanceRate: 0.49,
      tag: 'chassidut',
      timeBucket: 'morning_06_12',
    },
    {
      name: 'שמחת בית השואבה - ליל ראשון',
      date: daysOffsetAtTime(-4, 21, 30),
      description: 'שמחה וריקודים לתוך הלילה בסוכה הגדולה בליווי תזמורת',
      isActive: true,
      attendanceRate: 0.86,
      tag: 'simchat_beit_hashoeva',
      timeBucket: 'night_21_06',
    },
    {
      name: 'שיעור צהריים - אושפיזין דחג הסוכות',
      date: daysOffsetAtTime(-3, 13, 30),
      description: 'שיעור קצר ומרתק על האושפיזין החסידיים באוהל הלימוד',
      isActive: true,
      attendanceRate: 0.46,
      tag: 'shiur',
      timeBucket: 'afternoon_12_17',
    },
    {
      name: 'התוועדות סוכה מרכזית - שמחה פורצת גדר',
      date: daysOffsetAtTime(-3, 19, 30),
      description: 'התוועדות עמוקה ומאחדת בסוכה הגדולה עם אורחות מכל העולם',
      isActive: true,
      attendanceRate: 0.71,
      tag: 'farbrengen',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'שמחת בית השואבה המרכזית',
      date: daysOffsetAtTime(-2, 22, 0),
      description: 'המעמד המרכזי של שמחת בית השואבה בקינגסטון לתוך הלילה',
      isActive: true,
      attendanceRate: 0.91,
      tag: 'simchat_beit_hashoeva',
      timeBucket: 'night_21_06',
    },
    {
      name: 'כינוס צבאות השם וההגרלה הגדולה',
      date: daysOffsetAtTime(-1, 17, 30),
      description: 'כינוס מיוחד, הכרזת הפסוקים, סיכומי מבצעים וחלוקת פרסים',
      isActive: true,
      attendanceRate: 0.77,
      tag: 'rally',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'שיעור בוקר מיוחד - הכנה להושענא רבה',
      date: new Date(now.getTime() - 3 * 3600 * 1000), // לפני 3 שעות
      description: 'שיעור מרוכז בעניני הושענא רבה ושמיני עצרת',
      isActive: true,
      attendanceRate: 0.55,
      tag: 'shiur',
      timeBucket: 'morning_06_12',
    },

    // --- אירועים עתידיים (6 אירועים מגוונים לבדיקת המלצות!) ---
    {
      name: 'סדר חסידות בוקר ושיעור מסכם',
      date: daysOffsetAtTime(1, 10, 0),
      description: 'סדר לימוד בוקר מיוחד ושיעור חסידות מסכם לחודש תשרי',
      isActive: true,
      attendanceRate: 0,
      tag: 'shiur',
      timeBucket: 'morning_06_12',
    },
    {
      name: 'שיעור צהריים - צאתכם לשלום',
      date: daysOffsetAtTime(1, 14, 30),
      description: 'שיעור הכנה לקראת החזרה הביתה והמשך הפעילות',
      isActive: true,
      attendanceRate: 0,
      tag: 'shiur',
      timeBucket: 'afternoon_12_17',
    },
    {
      name: 'התוועדות אחדות ונעילת החג',
      date: daysOffsetAtTime(2, 19, 30),
      description: 'התוועדות עמוקה והחלטות טובות לקראת היציאה לשליחות השנתית',
      isActive: true,
      attendanceRate: 0,
      tag: 'farbrengen',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'כינוס סיכום מבצעים - אורחות המלך',
      date: daysOffsetAtTime(3, 17, 30),
      description: 'כינוס מרכזי וחלוקת פרסי הצטיינות לכל הקבוצות',
      isActive: true,
      attendanceRate: 0,
      tag: 'rally',
      timeBucket: 'evening_17_21',
    },
    {
      name: 'הקפות שניות ושמחת תורה מרכזית',
      date: daysOffsetAtTime(3, 21, 30),
      description: 'ריקודים והקפות שניות בשמחת בית השואבה של שמחת תורה לתוך הלילה',
      isActive: true,
      attendanceRate: 0,
      tag: 'simchat_beit_hashoeva',
      timeBucket: 'night_21_06',
    },
    {
      name: 'באנקעט סיום תשרי וחלוקת תעודות',
      date: daysOffsetAtTime(4, 18, 30),
      description: 'כינוס ובאנקעט נעילת החודש השביעי - צאתכם לשלום והחלטות טובות',
      isActive: true,
      attendanceRate: 0,
      tag: 'banquet',
      timeBucket: 'evening_17_21',
    },
  ];

  const createdEvents: any[] = [];
  for (const ec of eventsConfig) {
    const event = new EventModel({
      tenantId: primaryTenantId,
      group_id: primaryTenantId.toString(),
      name: ec.name,
      date: ec.date,
      description: ec.description,
      isActive: ec.isActive,
    });
    await event.save();
    createdEvents.push({
      ...event.toObject(),
      attendanceRate: ec.attendanceRate,
      tag: ec.tag,
      timeBucket: ec.timeBucket,
    });
  }

  console.log(`   ✅ נוצרו ${createdEvents.length} אירועים (26 עבר/הווה, 6 עתידיים).\n`);

  // --------------------------------------------------------------------------
  // 4. יצירת כניסות (Entries) עם התפלגות מותאמת פרסונות וזמנים
  // --------------------------------------------------------------------------
  console.log('🚪 [5/5] יוצר כניסות (Entries) מדומות עם דפוסי התנהגות ריאליסטיים...');

  const getPersonaAffinity = (
    persona: Persona,
    tag: EventCategoryTag,
    timeBucket: string
  ): number => {
    switch (persona) {
      case 'morning_study':
        if (tag === 'shiur' || tag === 'chassidut') return 0.92;
        if (timeBucket === 'morning_06_12' || timeBucket === 'afternoon_12_17') return 0.78;
        return 0.35;
      case 'farbrengen_evening':
        if (tag === 'farbrengen') return 0.90;
        if (timeBucket === 'evening_17_21') return 0.75;
        return 0.40;
      case 'celebration_night':
        if (tag === 'simchat_beit_hashoeva' || tag === 'rally') return 0.93;
        if (timeBucket === 'night_21_06') return 0.80;
        return 0.30;
      case 'all_around_vip':
        return 0.78;
      case 'occasional':
      default:
        return 0.22;
    }
  };

  const entriesToInsert: any[] = [];
  const scannerIds = availableScanners.map(s => s._id);

  for (const event of createdEvents) {
    if (event.attendanceRate === 0) continue; // אירועים עתידיים ללא כניסות

    // סינון משתתפות שנרשמו עד תאריך האירוע ומאושרות כניסה
    const eligibleParticipants = participantsToInsert.filter(
      p => p.createdAt <= event.date && p.isApproved
    );

    const targetEnteredCount = Math.round(eligibleParticipants.length * event.attendanceRate);

    // דירוג הסתברותי של זכאיות לפי התאמת הפרסונה לאירוע + רעש אקראי מבוקר (ליצירת שונות טבעית)
    const weighted = eligibleParticipants.map(p => {
      const persona = participantPersona.get(p._id.toString()) || 'occasional';
      const affinity = getPersonaAffinity(persona, event.tag, event.timeBucket);
      const score = affinity * 0.6 + Math.random() * 0.55;
      return { participant: p, persona, score };
    });

    weighted.sort((a, b) => b.score - a.score);
    const attendees = weighted.slice(0, targetEnteredCount);

    // התפלגות כניסה לאורך זמן סביב מועד האירוע (פעמון כניסות כל 5 דקות)
    // חלוקה ל-10 חלונות של 5 דקות: החל מ-30 דקות לפני האירוע ועד 20 דקות אחריו
    const distributionWeights = [3, 6, 12, 18, 26, 20, 14, 8, 4, 2];
    const totalWeight = distributionWeights.reduce((a, b) => a + b, 0);

    let attendeeIndex = 0;
    for (let bucketIdx = 0; bucketIdx < distributionWeights.length; bucketIdx++) {
      const bucketWeight = distributionWeights[bucketIdx];
      const countInBucket = Math.round((bucketWeight / totalWeight) * targetEnteredCount);

      const bucketOffsetMinutes = (bucketIdx - 6) * 5;
      const bucketBaseTime = new Date(event.date.getTime() + bucketOffsetMinutes * 60 * 1000);

      for (let k = 0; k < countInBucket && attendeeIndex < attendees.length; k++) {
        const { participant } = attendees[attendeeIndex++];
        const scannerId = scannerIds[Math.floor(Math.random() * scannerIds.length)];

        const randomSeconds = Math.floor(Math.random() * 280);
        const entryTime = new Date(bucketBaseTime.getTime() + randomSeconds * 1000);
        const method = Math.random() < 0.85 ? 'barcode' : 'manual';

        entriesToInsert.push({
          tenantId: primaryTenantId,
          participantId: participant._id,
          eventId: event._id,
          scannerId,
          entryTime,
          method,
          createdAt: entryTime,
          updatedAt: entryTime,
        });
      }
    }

    // אם נשארו עוד כמה עקב עיגול מספרים
    while (attendeeIndex < attendees.length) {
      const { participant } = attendees[attendeeIndex++];
      const scannerId = scannerIds[Math.floor(Math.random() * scannerIds.length)];
      const entryTime = new Date(event.date.getTime() + Math.floor(Math.random() * 15) * 60 * 1000);
      entriesToInsert.push({
        tenantId: primaryTenantId,
        participantId: participant._id,
        eventId: event._id,
        scannerId,
        entryTime,
        method: 'barcode',
        createdAt: entryTime,
        updatedAt: entryTime,
      });
    }
  }

  // שמירת כל הכניסות ב-Bulk
  if (entriesToInsert.length > 0) {
    await EntryModel.collection.insertMany(entriesToInsert);
  }

  console.log(`   ✅ נוצרו ${entriesToInsert.length} כניסות מתועדות ומקושרות.\n`);

  // סנכרון פרופילי המשתתפות מול שירות ההמלצות (Backfill) אם השירות זמין
  if (process.env.RECOMMENDATION_SERVICE_URL) {
    console.log('🤖 מסנכרן פרופילי המלצות (Backfill) מול שירות ההמלצות...');
    try {
      const backfillRes = await recommendationClient.triggerBackfill();
      console.log(`   ✅ Backfill הושלם: עודכנו ${backfillRes.participants_updated} משתתפות.\n`);
    } catch (err: any) {
      console.warn(
        `   ⚠️ לא ניתן היה להריץ Backfill אוטומטית (${err?.message || err}). יש להריץ POST /api/recommendations/backfill כשהשירות פעיל.\n`
      );
    }
  }

  // --------------------------------------------------------------------------
  // סיכום נתונים עבור דף המטריקות
  // --------------------------------------------------------------------------
  const totalUsersCount = await UserModel.countDocuments();
  console.log('====================================================');
  console.log('📊 סיכום נתונים למערכת ולדף המטריקות:');
  console.log('====================================================');
  console.log(`👤 סך הכל משתמשים במערכת: ${totalUsersCount}`);
  console.log(`🎫 סך הכל משתתפות רשומות: ${participantsToInsert.length}`);
  console.log(`📅 סך הכל אירועים: ${createdEvents.length}`);
  console.log(`🚪 סך הכל כניסות בפועל: ${entriesToInsert.length}\n`);

  console.log('📋 פירוט נוכחות ומטריקות לפי אירוע:');
  console.log('----------------------------------------------------------------------');
  console.log('שם האירוע                       | רשומות | נכנסו | אחוז נוכחות | סטטוס');
  console.log('----------------------------------------------------------------------');

  for (const event of createdEvents) {
    const regCount = participantsToInsert.filter(p => p.createdAt <= event.date).length;
    const enterCount = entriesToInsert.filter(e => e.eventId.toString() === event._id.toString()).length;
    const pct = regCount > 0 ? ((enterCount / regCount) * 100).toFixed(1) : '0.0';
    const status = event.date < now ? 'הסתיים' : 'עתידי';

    const paddedName = event.name.padEnd(32, ' ');
    const paddedReg = String(regCount).padStart(6, ' ');
    const paddedEnter = String(enterCount).padStart(5, ' ');
    const paddedPct = `${pct}%`.padStart(11, ' ');

    console.log(`${paddedName} | ${paddedReg} | ${paddedEnter} | ${paddedPct} | ${status}`);
  }
  console.log('----------------------------------------------------------------------\n');

  console.log('🔑 פרטי התחברות לדוגמה למערכת:');
  console.log('----------------------------------------------------------------------');
  console.log(`👑 מנהל ראשי (SuperAdmin):`);
  console.log(`   שם משתמש: admin`);
  console.log(`   סיסמה:    ${superAdminPassword}`);
  console.log('');
  console.log(`👩‍💼 מנהלות (Admins):`);
  console.log(`   שמות משתמש: witzenhandler, yarel, blili, benisti, lalum, lerner, achotshri`);
  console.log(`   סיסמה:      ${defaultPassword}`);
  console.log('');
  console.log(`📱 עמדות סריקה (Scanners):`);
  console.log(`   שמות משתמש: scanner, scanner_main, scanner_side, scanner_hall, scanner_mobile`);
  console.log(`   סיסמה:      ${defaultPassword}`);
  console.log('----------------------------------------------------------------------\n');
  console.log('🎉 תהליך ה-SEED הסתיים בהצלחה! עכשיו תוכל לראות מטריקות מלאות בדף המטריקות.\n');
}

/**
 * נקודת כניסה ראשית בהרצה ישירה דרך npm run seed
 */
async function main() {
  try {
    await connectDB();
    await seedData({ clearExisting: true });
  } catch (error) {
    console.error('❌ שגיאה בהרצת Seed:', error);
    process.exit(1);
  } finally {
    await disconnectDB();
    process.exit(0);
  }
}

// הרצה ישירה אם הקובץ נקרא ישירות
if (require.main === module) {
  main();
}

export default seedData;