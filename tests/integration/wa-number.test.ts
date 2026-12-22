import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WA_HEALTH_INTERVAL_MS, ensureWaHealthScheduled, runWaHealth } from "@/jobs/handlers/wa-health";
import { JOB_TYPES } from "@/jobs/types";
import { db } from "@/lib/db";
import * as log from "@/lib/observability/log";
import {
  checkWhatsappConnection,
  clearWaIssue,
  ensureConfiguredWaNumber,
  ensureWaNumber,
  getWhatsappScreen,
} from "@/lib/services/wa-number";
import type { SessionUser } from "@/lib/session";
import { WaApiError } from "@/lib/whatsapp/errors";
import { checks } from "@/watchdog/checks";
import { HEARTBEAT, getHeartbeat, setHeartbeat } from "@/watchdog/heartbeat";
import { FAKE_PHONE_NUMBER_ID, fakeWaApi } from "../helpers/fake-wa-api";
import { resetDb } from "../helpers/reset-db";

/**
 * מסך 17 (אפיון 1.5): המספר מהסביבה, ההפעלה בפעם הראשונה שהמערכת רואה אותו, הבדיקה
 * התקופתית מול Meta, "תקלה" והחזרה ל"פעיל", מה שהמסך מציג וה-watchdog — מול הבסיס
 * האמיתי ו-Meta מזויפת (`fakeWaApi`). **אף בדיקה כאן אינה נוגעת ברשת**: כל קריאה
 * שפונה ל-Meta מקבלת `api` מפורש, כי בלעדיו השירות בוחר את ה-Graph האמיתי.
 */

const NOW = new Date("2026-10-05T09:00:00Z");
const HOUR = 60 * 60_000;

let admin: SessionUser;

/** המספר בסביבה, עם טוקן — המצב בפריסה שהוואטסאפ הוגדר בה */
function configure(): void {
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", FAKE_PHONE_NUMBER_ID);
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
}

/** שורה של המספר, כאילו המערכת כבר ראתה אותו ובדקה אותו */
async function seedNumber(
  overrides: Partial<{ status: "CONNECTED" | "ERROR"; lastError: string | null; displayPhone: string | null }> = {},
) {
  return db.waNumber.create({
    data: {
      phoneNumberId: FAKE_PHONE_NUMBER_ID,
      displayPhone: "+972 50-000-0009",
      verifiedName: "Y&Y אחזקה",
      activatedAt: new Date(NOW.getTime() - 48 * HOUR),
      ...overrides,
    },
  });
}

const row = () => db.waNumber.findUniqueOrThrow({ where: { phoneNumberId: FAKE_PHONE_NUMBER_ID } });

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "");
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
  vi.stubEnv("WHATSAPP_INTAKE_ENABLED", "");
  vi.stubEnv("WHATSAPP_INTAKE_MODE", "");
  const user = await db.user.create({
    data: { role: "ADMIN", name: "מנהלת", phone: "0500000001", passwordHash: "x" },
  });
  admin = { id: user.id, name: user.name, role: "ADMIN", siteId: null };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.$disconnect();
});

// ─────────────────────────────── ההפעלה ───────────────────────────────

describe("ensureWaNumber — ההפעלה היא הפעם הראשונה שהמערכת רואה את המספר (§5.ה5 כלל 5)", () => {
  it("שורה חדשה: ההפעלה עכשיו, ובדיקה מיידית מול Meta באותה טרנזאקציה", async () => {
    const number = await ensureWaNumber(FAKE_PHONE_NUMBER_ID, NOW);
    expect(number).toMatchObject({ phoneNumberId: FAKE_PHONE_NUMBER_ID, activatedAt: NOW, status: "CONNECTED" });

    const jobs = await db.job.findMany({ where: { type: JOB_TYPES.waHealth } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "PENDING", runAt: NOW });
  });

  it("פעם שנייה: אותה שורה, ההפעלה לא זזה, ואין בדיקה נוספת", async () => {
    const first = await ensureWaNumber(FAKE_PHONE_NUMBER_ID, NOW);
    const second = await ensureWaNumber(FAKE_PHONE_NUMBER_ID, new Date(NOW.getTime() + HOUR));
    expect(second).toEqual(first);
    expect(await db.job.count({ where: { type: JOB_TYPES.waHealth } })).toBe(1);
  });

  it("שתי קריאות מקבילות (העלייה והודעה ראשונה) נפגשות על אותה שורה", async () => {
    const [a, b] = await Promise.all([
      ensureWaNumber(FAKE_PHONE_NUMBER_ID, NOW),
      ensureWaNumber(FAKE_PHONE_NUMBER_ID, NOW),
    ]);
    expect(a.id).toBe(b.id);
    expect(await db.waNumber.count()).toBe(1);
  });

  it("בעליית השרת: רק כשהמספר והטוקן מוגדרים", async () => {
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", FAKE_PHONE_NUMBER_ID);
    await ensureConfiguredWaNumber(NOW);
    expect(await db.waNumber.count()).toBe(0);

    configure();
    await ensureConfiguredWaNumber(NOW);
    expect((await row()).activatedAt).toEqual(NOW);
  });
});

// ─────────────────────────────── הבדיקה התקופתית ───────────────────────────────

describe("checkWhatsappConnection — הבדיקה מול Meta, כל 6 שעות", () => {
  it("בלי הגדרה: אין בדיקה, אין שורה ואין פנייה ל-Meta", async () => {
    const api = fakeWaApi();
    await expect(checkWhatsappConnection({ api, now: NOW })).resolves.toEqual({ kind: "wa-health", status: "not-configured" });
    expect(api.phoneNumberRequests).toHaveLength(0);
    expect(await db.waNumber.count()).toBe(0);
  });

  it("תשובה: 'פעיל', והמספר והשם העסקי כפי ש-Meta מציגה אותם", async () => {
    configure();
    const api = fakeWaApi({
      phoneNumbers: { [FAKE_PHONE_NUMBER_ID]: { displayPhone: "+972 55-251-3128", verifiedName: "יורם ויואל" } },
    });
    await expect(checkWhatsappConnection({ api, now: NOW })).resolves.toEqual({
      kind: "wa-health",
      status: "ok",
      recovered: false,
    });
    expect(api.phoneNumberRequests).toEqual([FAKE_PHONE_NUMBER_ID]);
    // הבדיקה הראשונה היא גם הפעם הראשונה שהמערכת רואה את המספר
    expect(await row()).toMatchObject({
      displayPhone: "+972 55-251-3128",
      verifiedName: "יורם ויואל",
      status: "CONNECTED",
      lastError: null,
      activatedAt: NOW,
    });
  });

  it("מספר ריק בתשובה אינו מוחק מספר שכבר ידוע", async () => {
    configure();
    await seedNumber();
    const api = fakeWaApi({ phoneNumbers: { [FAKE_PHONE_NUMBER_ID]: { displayPhone: "" } } });
    await checkWhatsappConnection({ api, now: NOW });
    expect((await row()).displayPhone).toBe("+972 50-000-0009");
  });

  it.each([
    ["auth", new WaApiError("Graph 401 (190)", "auth"), "token_revoked"],
    ["not_found", new WaApiError("Graph 404", "not_found"), "number_missing"],
    ["permanent", new WaApiError("Graph 400 (100)", "permanent"), "check_failed:Graph 400 (100)"],
  ] as const)("כשל %s: 'תקלה' עם הקוד %s", async (_kind, error, lastError) => {
    configure();
    await seedNumber();
    const outcome = await checkWhatsappConnection({ api: fakeWaApi({ failPhoneNumber: () => error }), now: NOW });
    expect(outcome).toMatchObject({ kind: "wa-health", status: "issue" });
    expect(await row()).toMatchObject({ status: "ERROR", lastError });
  });

  it("Meta אינה עונה: המצב אינו משתנה", async () => {
    configure();
    await seedNumber();
    const api = fakeWaApi({ failPhoneNumber: () => new WaApiError("Graph 503", "transient") });
    await expect(checkWhatsappConnection({ api, now: NOW })).resolves.toEqual({ kind: "wa-health", status: "unreachable" });
    expect(await row()).toMatchObject({ status: "CONNECTED", lastError: null });
  });

  it("Sentry רק במעבר ל'תקלה'; תקלה קיימת רק מעדכנת את הפירוט", async () => {
    configure();
    await seedNumber();
    const capture = vi.spyOn(log, "captureError");
    const failing = (message: string) => fakeWaApi({ failPhoneNumber: () => new WaApiError(message, "permanent") });

    await checkWhatsappConnection({ api: failing("ראשונה"), now: NOW });
    await checkWhatsappConnection({ api: failing("שנייה"), now: NOW });
    expect(capture).toHaveBeenCalledTimes(1);
    expect((await row()).lastError).toBe("check_failed:שנייה");
  });

  it("'תקלה' שנפתרה: הבדיקה הבאה מחזירה ל'פעיל' ומדווחת שהתאושש", async () => {
    configure();
    await seedNumber({ status: "ERROR", lastError: "token_revoked" });
    await expect(checkWhatsappConnection({ api: fakeWaApi(), now: NOW })).resolves.toEqual({
      kind: "wa-health",
      status: "ok",
      recovered: true,
    });
    expect(await row()).toMatchObject({ status: "CONNECTED", lastError: null });
  });
});

describe("clearWaIssue — שליחה שהצליחה מחזירה ל'פעיל'", () => {
  it("'תקלה' — חוזר ל'פעיל' בלי לחכות לבדיקה; 'פעיל' — אינו משתנה", async () => {
    const number = await seedNumber({ status: "ERROR", lastError: "token_revoked" });
    await clearWaIssue(number.id);
    expect(await row()).toMatchObject({ status: "CONNECTED", lastError: null });

    const before = await row();
    await clearWaIssue(number.id);
    expect((await row()).updatedAt).toEqual(before.updatedAt);
  });
});

// ─────────────────────────────── המסך ───────────────────────────────

describe("WA-S17-01 — מה מסך 17 מציג", () => {
  it("בלי הגדרה: 'לא הוגדר', בלי מספר, והקליטה כבויה", async () => {
    await expect(getWhatsappScreen(admin, NOW)).resolves.toEqual({
      configured: false,
      number: null,
      lastMessageAt: null,
      lastClaimsAt: null,
      mode: "off",
      unidentified: 0,
    });
  });

  it("מספר בלי טוקן: המסך אומר איזה מספר הוגדר, ושההגדרה חסרה", async () => {
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", FAKE_PHONE_NUMBER_ID);
    const screen = await getWhatsappScreen(admin, NOW);
    expect(screen.configured).toBe(false);
    expect(screen.number).toEqual({
      phoneNumberId: FAKE_PHONE_NUMBER_ID,
      displayPhone: null,
      verifiedName: null,
      status: null,
      issue: null,
    });
  });

  it("המספר, ההודעה האחרונה משירות הקליטה, הקריאה האחרונה של הרשימה, והשולחים שלא זוהו ב-30 יום", async () => {
    configure();
    const number = await seedNumber();
    const inbound = (hoursAgo: number, outcome: "IGNORED_UNIDENTIFIED" | "IGNORED_UNAUTHORIZED") => {
      const at = new Date(NOW.getTime() - hoursAgo * HOUR);
      return db.waMessage.create({
        data: { direction: "INBOUND", state: "DONE", numberId: number.id, type: "text", outcome, receivedAt: at, createdAt: at },
      });
    };
    await inbound(2, "IGNORED_UNIDENTIFIED");
    await inbound(1, "IGNORED_UNAUTHORIZED");
    await inbound(40 * 24, "IGNORED_UNIDENTIFIED");
    // הודעה יוצאת אינה "ההודעה האחרונה משירות הקליטה"
    await db.waMessage.create({
      data: { direction: "OUTBOUND", state: "SENT", numberId: number.id, type: "text", createdAt: NOW },
    });
    const claimsAt = new Date(NOW.getTime() - 20 * 60_000);
    await setHeartbeat(HEARTBEAT.intakeClaims, claimsAt);

    expect(await getWhatsappScreen(admin, NOW)).toEqual({
      configured: true,
      number: {
        phoneNumberId: FAKE_PHONE_NUMBER_ID,
        displayPhone: "+972 50-000-0009",
        verifiedName: "Y&Y אחזקה",
        status: "CONNECTED",
        issue: null,
      },
      lastMessageAt: new Date(NOW.getTime() - HOUR),
      lastClaimsAt: claimsAt,
      mode: "off",
      unidentified: 1,
    });
  });

  it("'תקלה' — הקוד מפוענח לנוסח שהמסך מציג", async () => {
    configure();
    await seedNumber({ status: "ERROR", lastError: "number_missing" });
    expect((await getWhatsappScreen(admin, NOW)).number).toMatchObject({ status: "ERROR", issue: { code: "number_missing" } });
  });

  it("מצב הקליטה: כבויה, בצל או פעילה — כפי שהוגדר בשרת", async () => {
    vi.stubEnv("WHATSAPP_INTAKE_NONPROD", "1");
    expect((await getWhatsappScreen(admin, NOW)).mode).toBe("off");
    vi.stubEnv("WHATSAPP_INTAKE_ENABLED", "1");
    expect((await getWhatsappScreen(admin, NOW)).mode).toBe("shadow");
    vi.stubEnv("WHATSAPP_INTAKE_MODE", "live");
    expect((await getWhatsappScreen(admin, NOW)).mode).toBe("live");
  });

  it("רק מנהל מערכת", async () => {
    const owner = await db.user.create({ data: { role: "OWNER", name: "בעלים", phone: "0500000002", passwordHash: "x" } });
    await expect(
      getWhatsappScreen({ id: owner.id, name: owner.name, role: "OWNER", siteId: null }, NOW),
    ).rejects.toThrow();
  });
});

// ─────────────────────────────── הג׳וב וה-watchdog ───────────────────────────────

describe("WA_HEALTH — ג׳וב שמתזמן את עצמו", () => {
  it("ממתין אחד בדיוק, בעוד 6 שעות", async () => {
    await ensureWaHealthScheduled(NOW);
    await ensureWaHealthScheduled(NOW);
    const jobs = await db.job.findMany({ where: { type: JOB_TYPES.waHealth } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: "PENDING", runAt: new Date(NOW.getTime() + WA_HEALTH_INTERVAL_MS) });
  });

  it("מספר חדש: הבדיקה המיידית היא הממתינה, וה-ensure אינו מוסיף עוד אחת", async () => {
    await ensureWaNumber(FAKE_PHONE_NUMBER_ID, NOW);
    await ensureWaHealthScheduled(NOW);
    const jobs = await db.job.findMany({ where: { type: JOB_TYPES.waHealth } });
    expect(jobs.map((job) => job.runAt)).toEqual([NOW]);
  });

  it("'לא הוגדר' היא תשובה — הפעימה נרשמת", async () => {
    await expect(runWaHealth(NOW, { api: fakeWaApi() })).resolves.toEqual({ kind: "wa-health", status: "not-configured" });
    expect(await getHeartbeat(HEARTBEAT.waHealth)).toEqual(NOW);
  });

  it("Meta אינה עונה — הפעימה אינה נרשמת, כדי שה-watchdog ידע", async () => {
    configure();
    await seedNumber();
    const api = fakeWaApi({ failPhoneNumber: () => new WaApiError("Graph 503", "transient") });
    await expect(runWaHealth(NOW, { api })).resolves.toMatchObject({ status: "unreachable" });
    expect(await getHeartbeat(HEARTBEAT.waHealth)).toBeNull();
  });
});

describe("watchdog — wa-number-healthy", () => {
  const check = () => {
    const found = checks.find((candidate) => candidate.name === "wa-number-healthy");
    if (!found) throw new Error("הבדיקה חסרה");
    return found;
  };

  it("סביבה בלי וואטסאפ — עוברת, גם כשנשארה שורה בתקלה", async () => {
    await seedNumber({ status: "ERROR", lastError: "token_revoked" });
    await expect(check().run(NOW)).resolves.toBeUndefined();
  });

  it("המספר שבסביבה ב'תקלה' — זורקת, עם הקוד", async () => {
    configure();
    await seedNumber({ status: "ERROR", lastError: "token_revoked" });
    await setHeartbeat(HEARTBEAT.waHealth, NOW);
    await expect(check().run(NOW)).rejects.toThrow("token_revoked");
  });

  it("'פעיל' ופעימה טרייה — עוברת; פעימה בת 14 שעות — זורקת", async () => {
    configure();
    await seedNumber();
    await setHeartbeat(HEARTBEAT.waHealth, new Date(NOW.getTime() - 5 * HOUR));
    await expect(check().run(NOW)).resolves.toBeUndefined();

    await setHeartbeat(HEARTBEAT.waHealth, new Date(NOW.getTime() - 14 * HOUR));
    await expect(check().run(NOW)).rejects.toThrow("בדיקת הוואטסאפ מול Meta");
  });

  it("מוגדר ועוד לא נראה (אין שורה) — הפעימה היא שקובעת", async () => {
    configure();
    await setHeartbeat(HEARTBEAT.waHealth, new Date(NOW.getTime() - HOUR));
    await expect(check().run(NOW)).resolves.toBeUndefined();
  });
});
