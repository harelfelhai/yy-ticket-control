import { enqueue } from "@/jobs/queue";
import { JOB_TYPES } from "@/jobs/types";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { captureError, logInfo, logWarn } from "@/lib/observability/log";
import { canManageAdmin } from "@/lib/permissions";
import { type SessionUser, toViewer } from "@/lib/session";
import type { WaApi } from "@/lib/whatsapp/api";
import { type WaIssue, decodeIssue, encodeIssue } from "@/lib/whatsapp/connection-issue";
import { WaApiError } from "@/lib/whatsapp/errors";
import { HEARTBEAT, getHeartbeat } from "@/watchdog/heartbeat";
import { assertAdmin } from "./admin";
import { waApi } from "./wa-client";

/**
 * המספר שהמערכת משרתת — מסך 17 (אפיון 1.5): מסך מצב, בלי חיבור וניתוק.
 *
 * **המספר מוגדר בסביבה** (`WHATSAPP_PHONE_NUMBER_ID`), ואת המספר עצמו מחזיק שירות
 * הקליטה של העסק (`docs/intake-relay.md`). מה שהמערכת שומרת עליו הוא שורה אחת
 * (`WaNumber`): ממנה נמדדת ההפעלה (§5.ה5 כלל 5), אליה מצביעות ההודעות, ובה מה
 * ש-Meta מוסרת על המספר ומצב ההרשאה של המערכת לשלוח ממנו.
 *
 * **המצב הוא תוצאה של בדיקה, לא של פעולה של אדם.** כל 6 שעות, ובפעם הראשונה
 * שהמספר נראה, המערכת קוראת את המספר מ-Meta בטוקן שלה. תשובה — "פעיל"; טוקן
 * שנדחה או מספר שאינו קיים — "תקלה" עם הנוסח שאומר מה לעשות. שליחה שהצליחה
 * מחזירה ל"פעיל" בלי לחכות לבדיקה הבאה (`clearWaIssue`).
 */

export interface WaNumberDeps {
  /** מוזרק בבדיקות. בלעדיו — Graph, בטוקן שבסביבה (`wa-client.ts`). */
  api?: WaApi;
  now?: Date;
}

/** החלון של ספירת השולחים שלא זוהו במסך 17 (§2.7 שלב 2) */
const UNIDENTIFIED_WINDOW_MS = 30 * 24 * 60 * 60_000;

const ROW_SELECT = { id: true, phoneNumberId: true, activatedAt: true, status: true } as const;

export interface WaNumberRow {
  id: string;
  phoneNumberId: string;
  activatedAt: Date;
  status: "CONNECTED" | "ERROR";
}

// ─────────────────────────────── המספר המוגדר ───────────────────────────────

/**
 * השורה של המספר — **ונוצרת בפעם הראשונה שהמערכת רואה אותו**: בעליית השרת עם
 * ההגדרה, בקריאה הראשונה של שירות הקליטה, או בהודעה הראשונה ממנו. זו ההפעלה של
 * הקליטה במערכת (§5.ה5 כלל 5): הודעה שנשלחה לפניה אינה נקלטת, גם כשהיא מגיעה
 * באיחור.
 *
 * **שורה חדשה מזמינה בדיקה מיידית**, באותה טרנזאקציה: כך מסך 17 מציג את המספר
 * ואת השם העסקי מ-Meta תוך שניות, וטוקן שגוי מתגלה עכשיו ולא בעוד 6 שעות.
 * שתי קריאות מקבילות נפגשות על האינדקס הייחודי, והשנייה קוראת את מה שהראשונה יצרה.
 */
export async function ensureWaNumber(phoneNumberId: string, now: Date = new Date()): Promise<WaNumberRow> {
  const existing = await db.waNumber.findUnique({ where: { phoneNumberId }, select: ROW_SELECT });
  if (existing) return existing;
  try {
    const created = await db.$transaction(async (tx) => {
      const row = await tx.waNumber.create({ data: { phoneNumberId, activatedAt: now }, select: ROW_SELECT });
      await enqueue(tx, JOB_TYPES.waHealth, {}, now);
      return row;
    });
    logInfo("wa.number.activated", { numberId: created.id });
    return created;
  } catch (error) {
    if ((error as { code?: unknown }).code !== "P2002") throw error;
    return db.waNumber.findUniqueOrThrow({ where: { phoneNumberId }, select: ROW_SELECT });
  }
}

/** בעליית השרת: מספר שהוגדר מקבל את השורה שלו (`ensureWaNumber`). בלי הגדרה — דבר. */
export async function ensureConfiguredWaNumber(now: Date = new Date()): Promise<void> {
  const config = env.whatsappNumber();
  if (config) await ensureWaNumber(config.phoneNumberId, now);
}

// ─────────────────────────────── בדיקה תקופתית ───────────────────────────────

export type WaHealthOutcome = { kind: "wa-health" } & (
  | { status: "not-configured" }
  /** Meta לא ענתה — המצב לא השתנה, והפעימה אינה נרשמת */
  | { status: "unreachable" }
  /** `recovered` — המספר היה ב"תקלה", והבדיקה הראתה שהיא נפתרה */
  | { status: "ok"; recovered: boolean }
  | { status: "issue"; issue: WaIssue["code"] }
);

/**
 * הבדיקה התקופתית (ג׳וב `WA_HEALTH`, כל 6 שעות; מסך 17): האם ההרשאה של המערכת לשלוח
 * מהמספר בתוקף, והאם המספר קיים. שתי השאלות נענות בבקשה אחת, שנעשית בטוקן של המערכת.
 * התשובה גם מעדכנת את המספר והשם העסקי כפי ש-Meta מציגה אותם.
 */
export async function checkWhatsappConnection(deps: WaNumberDeps = {}): Promise<WaHealthOutcome> {
  const kind = "wa-health" as const;
  const now = deps.now ?? new Date();
  const config = env.whatsappNumber();
  if (!config) return { kind, status: "not-configured" };

  const number = await ensureWaNumber(config.phoneNumberId, now);
  let info;
  try {
    info = await waApi(deps.api).getPhoneNumber(config.phoneNumberId);
  } catch (error) {
    if (!(error instanceof WaApiError)) throw error;
    if (error.kind === "auth") return reportWaIssue(number.id, { code: "token_revoked" });
    if (error.kind === "not_found") return reportWaIssue(number.id, { code: "number_missing" });
    if (error.kind === "permanent") return reportWaIssue(number.id, { code: "check_failed", error: error.message });
    logWarn("wa.health.unreachable", { numberId: number.id, code: error.code ?? null });
    return { kind, status: "unreachable" };
  }

  await db.waNumber.update({
    where: { id: number.id },
    data: {
      // מספר ריק בתשובה אינו מוחק מספר שכבר ידוע
      ...(info.displayPhone ? { displayPhone: info.displayPhone } : {}),
      verifiedName: info.verifiedName,
      status: "CONNECTED",
      lastError: null,
    },
  });
  const recovered = number.status === "ERROR";
  if (recovered) logInfo("wa.number.recovered", { numberId: number.id, via: "health" });
  return { kind, status: "ok", recovered };
}

/**
 * מצב "תקלה" עם הקוד שלה. **Sentry רק במעבר**: מספר שכבר בתקלה נשאר בה עד בדיקה
 * או שליחה שמצליחות, וה-watchdog (`wa-number-healthy`) מתריע עליו בכל סבב. התיאור
 * עצמו מתעדכן גם בתקלה קיימת, כי הבדיקה האחרונה יודעת יותר מזו שלפניה.
 */
export async function reportWaIssue(numberId: string, issue: WaIssue): Promise<WaHealthOutcome> {
  const lastError = encodeIssue(issue);
  const changed = await db.waNumber.updateMany({
    where: { id: numberId, status: "CONNECTED" },
    data: { status: "ERROR", lastError },
  });
  if (changed.count > 0) {
    logWarn("wa.number.issue", { numberId, issue: issue.code });
    captureError(new Error(`ההרשאה של המערכת לשלוח מהמספר בוואטסאפ במצב תקלה: ${issue.code}`), {
      fingerprint: ["wa-connection-issue", issue.code],
      level: "warning",
    });
  } else {
    await db.waNumber.updateMany({ where: { id: numberId, status: "ERROR" }, data: { lastError } });
  }
  return { kind: "wa-health", status: "issue", issue: issue.code };
}

/**
 * שליחה שהצליחה מוכיחה שההרשאה בתוקף ושהמספר קיים — "תקלה" חוזרת ל"פעיל" בלי
 * לחכות לבדיקה הבאה. במצב הרגיל העדכון אינו מוצא שורה, ואינו משנה דבר.
 */
export async function clearWaIssue(numberId: string): Promise<void> {
  const { count } = await db.waNumber.updateMany({
    where: { id: numberId, status: "ERROR" },
    data: { status: "CONNECTED", lastError: null },
  });
  if (count > 0) logInfo("wa.number.recovered", { numberId, via: "send" });
}

// ─────────────────────────────── המסך ───────────────────────────────

export type WaIntakeMode = "live" | "shadow" | "off";

export interface WhatsappScreen {
  /** המספר והטוקן מוגדרים בסביבה. בלעדיהם — "הוואטסאפ עוד לא הוגדר בשרת" */
  configured: boolean;
  /** המספר שהוגדר, ומה שידוע עליו. null — לא הוגדר מספר. */
  number: {
    phoneNumberId: string;
    /** כפי ש-Meta מוסרת; null עד הבדיקה הראשונה */
    displayPhone: string | null;
    verifiedName: string | null;
    /** null — המערכת עוד לא ראתה את המספר (אין לו שורה) */
    status: "CONNECTED" | "ERROR" | null;
    issue: WaIssue | null;
  } | null;
  /** מתי הגיעה ההודעה האחרונה משירות הקליטה */
  lastMessageAt: Date | null;
  /** מתי השירות קרא לאחרונה את רשימת המשתמשים המורשים (`/api/intake/v1/claims`) */
  lastClaimsAt: Date | null;
  mode: WaIntakeMode;
  /** הודעות עם "תקלה" משולח שלא זוהה, ב-30 הימים האחרונים (§2.7 שלב 2) */
  unidentified: number;
}

/** מצב הקליטה כפי שהוא מוגדר בשרת (מסך 17): פעילה, בצל או כבויה */
export function whatsappIntakeMode(): WaIntakeMode {
  return env.whatsappIntakeEnabled() ? env.whatsappIntakeMode() : "off";
}

/**
 * האם להציג בראש הלוח "הוואטסאפ בתקלה" (מסך 1) — **למנהל המערכת בלבד, ורק כשהמספר
 * המוגדר במצב "תקלה"**. בלי מספר, או כשהכול תקין — אין באנר (חיווי ירוק קבוע מלמד
 * להפסיק לקרוא). שאילתה אחת, רזה, כי הלוח נטען לכל מנהל בכל כניסה.
 */
export async function whatsappNeedsAttention(actor: SessionUser): Promise<boolean> {
  if (!canManageAdmin(toViewer(actor))) return false;
  const phoneNumberId = env.whatsappPhoneNumberId();
  if (!phoneNumberId) return false;
  const row = await db.waNumber.findUnique({ where: { phoneNumberId }, select: { status: true } });
  return row?.status === "ERROR";
}

/** מה שמסך 17 מציג — מהבסיס ומהסביבה בלבד, בלי פנייה ל-Meta */
export async function getWhatsappScreen(actor: SessionUser, now: Date = new Date()): Promise<WhatsappScreen> {
  assertAdmin(actor);
  const phoneNumberId = env.whatsappPhoneNumberId();
  const row = phoneNumberId
    ? await db.waNumber.findUnique({
        where: { phoneNumberId },
        select: { id: true, displayPhone: true, verifiedName: true, status: true, lastError: true },
      })
    : null;

  const [lastInbound, lastClaimsAt, unidentified] = await Promise.all([
    row
      ? db.waMessage.findFirst({
          where: { numberId: row.id, direction: "INBOUND" },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        })
      : null,
    getHeartbeat(HEARTBEAT.intakeClaims),
    db.waMessage.count({
      where: {
        outcome: "IGNORED_UNIDENTIFIED",
        receivedAt: { gte: new Date(now.getTime() - UNIDENTIFIED_WINDOW_MS) },
      },
    }),
  ]);

  return {
    configured: env.whatsappNumber() !== undefined,
    number: phoneNumberId
      ? {
          phoneNumberId,
          displayPhone: row?.displayPhone ?? null,
          verifiedName: row?.verifiedName ?? null,
          status: row?.status ?? null,
          issue: row?.status === "ERROR" ? decodeIssue(row.lastError) : null,
        }
      : null,
    lastMessageAt: lastInbound?.createdAt ?? null,
    lastClaimsAt,
    mode: whatsappIntakeMode(),
    unidentified,
  };
}
