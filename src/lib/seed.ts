import { randomBytes } from "node:crypto";
import { hashPassword } from "@/lib/auth";
import { db } from "@/lib/db";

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

/** הטלפון של משתמש המנהל שה-seed יוצר — הזיהוי להתחברות הראשונה */
export const SEED_ADMIN_PHONE = "0500000000";

export interface SeedResult {
  domains: number;
  /** האם נוצר עכשיו משתמש מנהל (false = כבר היה קיים, והסיסמה לא שונתה) */
  adminCreated: boolean;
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

  const existing = await db.user.findUnique({ where: { phone: SEED_ADMIN_PHONE } });
  if (existing) {
    log(`משתמש מנהל כבר קיים (${SEED_ADMIN_PHONE}) — הסיסמה לא שונתה.`);
    return { domains: DOMAINS.length, adminCreated: false };
  }

  // סיסמה קבועה מותרת רק כשמעבירים אותה במפורש (בדיקות E2E, או התקנה
  // שבה אין דרך לקרוא את הלוג). בכל מקרה אחר נוצרת סיסמה אקראית ומודפסת
  // פעם אחת — כדי שלא תיווצר סביבה חיה עם סיסמת ברירת מחדל ידועה.
  const password = process.env.SEED_ADMIN_PASSWORD ?? randomBytes(9).toString("base64url");

  await db.user.create({
    data: {
      role: "ADMIN",
      // שם ולא תיאור תפקיד: הכותרת מציגה "שם · תפקיד", ו-"מנהל מערכת ·
      // מנהל מערכת" נקרא כתקלה. המשתמש האמיתי ישנה את השם בכל מקרה.
      name: "מנהל ראשי",
      phone: SEED_ADMIN_PHONE,
      passwordHash: await hashPassword(password),
    },
  });

  log("\n─────────────────────────────────────");
  log("נוצר משתמש מנהל מערכת:");
  log(`  טלפון:  ${SEED_ADMIN_PHONE}`);
  log(`  סיסמה:  ${password}`);
  log("שמור אותה — היא לא תוצג שוב.");
  log("─────────────────────────────────────\n");

  return { domains: DOMAINS.length, adminCreated: true };
}
