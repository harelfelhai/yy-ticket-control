import { randomBytes } from "node:crypto";
import { hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { normalizeEmail, normalizePhone } from "@/lib/normalize";

/**
 * נתוני התחלה: משתמש מנהל מערכת, אתר לדוגמה, ורשימת התחומים.
 *
 * ה-seed הוא idempotent — הרצה חוזרת אינה משכפלת ואינה דורסת. הוא מיועד
 * לרוץ גם על סביבה חיה בפעם הראשונה, ושם דריסה של סיסמת המנהל הקיים היא
 * בדיוק מה שאסור שיקרה בטעות.
 *
 * שתי דרכים להריץ אותו:
 * - `npm run db:seed` (‏`prisma/seed.ts`) — מהמחשב, מול `DATABASE_URL`.
 * - `SEED_ON_BOOT=1` — בעליית השרת (`instrumentation.ts`), לאירוח שאין בו
 *   shell ואין בו גישה ציבורית לבסיס (תוכנית ה-Free של Railway, 1.12.2026).
 */

/**
 * רשימת התחומים ההתחלתית (Gate G2 בתוכנית — הרשימה בפועל טרם התקבלה מהמנהל).
 * הרשימה נלמדת ממילא: הזנת תחום שאינו קיים יוצרת אותו. אלה רק ערכי פתיחה
 * כדי שמנהל עבודה לא יתחיל מול שדה ריק.
 */
const DOMAINS = [
  "חשמל",
  "אינסטלציה",
  "אלומיניום",
  "ריצוף",
  "טיח וצבע",
  "נגרות",
  "דלתות",
  "איטום",
  "מיזוג",
  "גבס",
];

const DEMO_SITE = "אתר לדוגמה";

/** הטלפון של משתמש המנהל שה-seed יוצר כשלא נאמר אחרת — הזיהוי להתחברות הראשונה */
export const SEED_ADMIN_PHONE = "0500000000";

/** השם כשלא נאמר אחרת. "מנהל ראשי" ולא תיאור תפקיד — ראו ההערה ביצירה. */
export const SEED_ADMIN_NAME = "מנהל ראשי";

export interface SeedResult {
  domains: number;
  /** האם נוצר עכשיו משתמש מנהל (false = כבר היה קיים, והסיסמה לא שונתה) */
  adminCreated: boolean;
}

/**
 * פרטי המנהל מהסביבה, מנורמלים כמו בכרטיס המשתמש. ברירות המחדל כאן ולא
 * ב-`env.ts`, כדי שהקבועים המיוצאים (לבדיקות ול-E2E) יהיו מקור אמת אחד.
 */
function adminSpec() {
  const spec = env.seedAdmin();
  return {
    phone: spec.phone ? normalizePhone(spec.phone) : SEED_ADMIN_PHONE,
    email: spec.email ? normalizeEmail(spec.email) : undefined,
    name: spec.name?.trim() || SEED_ADMIN_NAME,
    password: spec.password,
  };
}

/**
 * משלים פרטים חסרים במנהל קיים — **בלי לגעת בסיסמה ובטלפון**: אימייל רק אם
 * אין לו אחד, ושם רק אם הוא עדיין ברירת המחדל. כך הגדרה שנוספה אחרי הזריעה
 * הראשונה (למשל האימייל של מי שמתחבר) עדיין נכנסת, ושינוי שהמשתמש עשה
 * בעצמו אינו נדרס. אימייל שכבר שייך למשתמש אחר נשאר אצלו.
 */
async function fillAdminGaps(
  existing: { id: string; email: string | null; name: string },
  spec: ReturnType<typeof adminSpec>,
  log: (line: string) => void,
): Promise<void> {
  const data: { email?: string; name?: string } = {};
  if (!existing.email && spec.email) {
    const taken = await db.user.findUnique({ where: { email: spec.email }, select: { id: true } });
    if (taken) log(`האימייל ${spec.email} כבר שייך למשתמש אחר — לא שויך למנהל.`);
    else data.email = spec.email;
  }
  if (existing.name === SEED_ADMIN_NAME && spec.name !== SEED_ADMIN_NAME) data.name = spec.name;
  if (Object.keys(data).length === 0) return;
  await db.user.update({ where: { id: existing.id }, data });
  log(`משתמש המנהל עודכן: ${Object.keys(data).join(", ")}.`);
}

export async function seedInitialData(log: (line: string) => void = console.log): Promise<SeedResult> {
  for (const name of DOMAINS) {
    await db.domain.upsert({ where: { name }, update: {}, create: { name } });
  }
  log(`תחומים: ${DOMAINS.length}`);

  const site = await db.site.upsert({
    where: { name: DEMO_SITE },
    update: {},
    create: { name: DEMO_SITE },
  });

  for (const buildingName of ["בניין א", "בניין ב"]) {
    const building = await db.building.upsert({
      where: { siteId_name: { siteId: site.id, name: buildingName } },
      update: {},
      create: { siteId: site.id, name: buildingName },
    });

    for (const number of ["1", "2", "3"]) {
      await db.apartment.upsert({
        where: { buildingId_number: { buildingId: building.id, number } },
        update: {},
        create: { buildingId: building.id, number },
      });
    }
  }
  log(`אתר "${site.name}": 2 בניינים, 6 דירות`);

  const spec = adminSpec();
  const existing = await db.user.findUnique({ where: { phone: spec.phone } });
  if (existing) {
    log(`משתמש מנהל כבר קיים (${spec.phone}) — הסיסמה לא שונתה.`);
    await fillAdminGaps(existing, spec, log);
    return { domains: DOMAINS.length, adminCreated: false };
  }

  // סיסמה קבועה מותרת רק כשמעבירים אותה במפורש (בדיקות E2E, או התקנה
  // שבה אין דרך לקרוא את הלוג). בכל מקרה אחר נוצרת סיסמה אקראית ומודפסת
  // פעם אחת — כדי שלא תיווצר סביבה חיה עם סיסמת ברירת מחדל ידועה.
  const password = spec.password ?? randomBytes(9).toString("base64url");

  await db.user.create({
    data: {
      role: "ADMIN",
      // שם ולא תיאור תפקיד: הכותרת מציגה "שם · תפקיד", ו-"מנהל מערכת ·
      // מנהל מערכת" נקרא כתקלה. המשתמש האמיתי ישנה את השם בכל מקרה.
      name: spec.name,
      phone: spec.phone,
      email: spec.email,
      passwordHash: await hashPassword(password),
    },
  });

  log("\n─────────────────────────────────────");
  log("נוצר משתמש מנהל מערכת:");
  log(`  טלפון:  ${spec.phone}`);
  if (spec.email) log(`  אימייל: ${spec.email}`);
  log(`  סיסמה:  ${password}`);
  log("שמור אותה — היא לא תוצג שוב.");
  log("─────────────────────────────────────\n");

  return { domains: DOMAINS.length, adminCreated: true };
}
