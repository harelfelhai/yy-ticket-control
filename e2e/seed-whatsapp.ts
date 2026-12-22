import "dotenv/config";
import { hashPassword } from "../src/lib/auth";
import { db } from "../src/lib/db";
import { HEARTBEAT } from "../src/watchdog/heartbeat";
import { WA_OWNER, WA_PHONE_NUMBER_ID } from "./whatsapp-fixtures";

/**
 * זורע מצבים של מסך 17 (וואטסאפ) — התשתית של `admin-whatsapp.spec.ts`.
 *
 * **ישירות בבסיס.** ב-E2E אין Meta ואין שירות קליטה: `server-env.ts` מגדיר לשרת את
 * המספר (`WA_PHONE_NUMBER_ID`) ומאפס את הטוקן, ולכן השרת אינו פונה ל-Meta לעולם.
 * הבדיקה מול Meta נבדקת ב-`tests/integration/wa-number.test.ts` עם Meta מזויפת. מה
 * שהמסך צריך הוא **מה שהבדיקה וההודעות משאירות אחריהן**: שורת `WaNumber` במצב מסוים,
 * הודעות ביומן ופעימה של קריאת רשימת המורשים.
 *
 * שימוש: `tsx e2e/seed-whatsapp.ts <connected|error|clear>`. **מאפס ולא מדלג**: כל
 * הרצה מוחקת את מה שזרעה קודם, כדי שכל תרחיש יתחיל נקי.
 */

const scenario = process.argv[2];
const HOUR = 60 * 60_000;

async function clear(): Promise<void> {
  await db.waMessage.deleteMany({ where: { number: { phoneNumberId: WA_PHONE_NUMBER_ID } } });
  await db.waNumber.deleteMany({ where: { phoneNumberId: WA_PHONE_NUMBER_ID } });
  await db.heartbeat.deleteMany({ where: { name: HEARTBEAT.intakeClaims } });
}

async function main(): Promise<void> {
  if (!["connected", "error", "clear"].includes(scenario ?? "")) {
    throw new Error("שימוש: seed-whatsapp.ts <connected|error|clear>");
  }
  await clear();
  if (scenario === "clear") return;

  // בעלים — לבדיקה שהמסך שמור למנהל המערכת בלבד
  await db.user.upsert({
    where: { phone: WA_OWNER.phone },
    create: { role: "OWNER", name: WA_OWNER.name, phone: WA_OWNER.phone, passwordHash: await hashPassword(WA_OWNER.password) },
    update: {},
  });

  const now = Date.now();
  const number = await db.waNumber.create({
    data: {
      phoneNumberId: WA_PHONE_NUMBER_ID,
      displayPhone: "+972 50-000-0077",
      verifiedName: "Y&Y אחזקה",
      status: scenario === "error" ? "ERROR" : "CONNECTED",
      lastError: scenario === "error" ? "token_revoked" : null,
      activatedAt: new Date(now - 48 * HOUR),
    },
  });

  // שתי הודעות "תקלה" משולח שוואטסאפ הסתירה, ואחת ישנה מ-30 יום שאינה נספרת.
  // ההודעה האחרונה משירות הקליטה היא זו של לפני שעה.
  for (const [hoursAgo, outcome] of [
    [3, "IGNORED_UNIDENTIFIED"],
    [2, "IGNORED_UNIDENTIFIED"],
    [24 * 40, "IGNORED_UNIDENTIFIED"],
    [1, "IGNORED_UNAUTHORIZED"],
  ] as const) {
    const at = new Date(now - hoursAgo * HOUR);
    await db.waMessage.create({
      data: { direction: "INBOUND", state: "DONE", numberId: number.id, type: "text", outcome, receivedAt: at, createdAt: at },
    });
  }

  const claimsAt = new Date(now - 20 * 60_000);
  await db.heartbeat.upsert({
    where: { name: HEARTBEAT.intakeClaims },
    create: { name: HEARTBEAT.intakeClaims, at: claimsAt },
    update: { at: claimsAt },
  });
}

// בלי top-level await: tsx מריץ את קובצי ה-`.ts` של הפרויקט כ-CommonJS
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
