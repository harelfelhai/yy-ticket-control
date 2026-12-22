import { signalJobEnqueued } from "@/jobs/signal";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { RETRY_AFTER_MIN_SEC, type RelayMessagesRequest, type RelayStatusesRequest } from "@/lib/intake-api/contract";
import { toWhatsAppNumber } from "@/lib/notifier/wa-share";
import { captureError } from "@/lib/observability/log";
import { type RelayDecision, relayVerdictOf, retryAfterSeconds } from "@/lib/whatsapp/relay";
import { type WebhookItem, WebhookParseError, parseWebhook } from "@/lib/whatsapp/webhook";
import { HEARTBEAT, setHeartbeat } from "@/watchdog/heartbeat";
import { type WaIntakeMode, ensureWaNumber, whatsappIntakeMode } from "./wa-number";
import { applyStatus, isAuthorizedSender, processWebhookEvent, recordWebhookEvent } from "./wa-webhook";

/**
 * **הצד של המערכת בחוזה עם שירות הקליטה** (`docs/intake-relay.md`, אפיון 1.5 §2.7).
 *
 * השירות מחזיק את המספר ומקבל מ-Meta כל הודעה. הוא קורא מכאן מי שולח פניות
 * (`buildWhatsappClaims`), שואל על כל צרור של שולח כזה (`relayWhatsappMessages`),
 * ומעביר את מצב המסירה של התשובות שהמערכת שלחה (`relayWhatsappStatuses`).
 *
 * **הצינור לא יודע שההודעות הגיעו דרך השירות.** צרור נשמר ביומן הקיים
 * (`WaWebhookEvent`, `WaMessage`) ומוכרע ב-`wa-intake.ts`, בדיוק כמו משלוח של Meta.
 * מה שנוסף כאן הוא רק התרגום של ההכרעה לשאלה שהשירות שואל: מי עונה לשולח.
 */

// ─────────────────────────────── claims ───────────────────────────────

export interface WhatsappClaims {
  version: 1;
  system: "tickets";
  generatedAt: string;
  whatsapp: {
    /** המספר שהמערכת משרתת; null כשהמספר או הטוקן חסרים, ואז השירות אינו מעביר דבר */
    phoneNumberId: string | null;
    mode: WaIntakeMode;
    /** `phone` בצורה שבה Meta מוסרת את השולח (`972…`); `bsuid` המזהה שנשמר עליו, או null */
    senders: { phone: string; bsuid: string | null }[];
  };
}

/**
 * מי שולח פניות. כל קריאה נרשמת כפעימה, ומסך 17 מציג מתי השירות קרא לאחרונה.
 * קריאה היא גם הפעם שבה המערכת רואה את המספר (`ensureWaNumber`), כמו עליית ה-worker.
 */
export async function buildWhatsappClaims(now: Date = new Date()): Promise<WhatsappClaims> {
  await setHeartbeat(HEARTBEAT.intakeClaims, now);
  const configured = env.whatsappNumber();
  const mode = whatsappIntakeMode();
  if (configured) await ensureWaNumber(configured.phoneNumberId, now);
  const senders = configured && mode !== "off" ? await listSenders() : [];
  return {
    version: 1,
    system: "tickets",
    generatedAt: now.toISOString(),
    whatsapp: { phoneNumberId: configured?.phoneNumberId ?? null, mode, senders },
  };
}

async function listSenders(): Promise<WhatsappClaims["whatsapp"]["senders"]> {
  const pilot = env.whatsappPilotPhones();
  // הסינון בשאילתה הוא קיצור; הכלל עצמו הוא `isAuthorizedSender`, אותו כלל של הזיהוי
  const users = await db.user.findMany({
    where: { active: true, whatsappIntakeEnabled: true },
    select: { phone: true, active: true, whatsappIntakeEnabled: true, whatsappUserId: true },
    orderBy: { createdAt: "asc" },
  });
  return users.flatMap((user) => {
    if (!isAuthorizedSender(user, pilot)) return [];
    const phone = toWhatsAppNumber(user.phone);
    return phone ? [{ phone, bsuid: user.whatsappUserId }] : [];
  });
}

// ─────────────────────────────── messages ───────────────────────────────

export type RelayMessagesResult =
  | { kind: "invalid"; issues: string[] }
  | { kind: "wrong_number" }
  | { kind: "pending"; retryAfterSec: number; recorded: boolean }
  | { kind: "decided"; mode: WaIntakeMode; messages: RelayDecision[]; recorded: boolean };

/**
 * שאלה על צרור. **אותה בקשה שוב היא גם הבירור**: הודעה נרשמת פעם אחת לפי ה-wamid,
 * ובקשה חוזרת מחזירה את המצב. רק הודעות שעוד אינן ביומן גורמות לשמירה של הגוף.
 */
export async function relayWhatsappMessages(
  request: RelayMessagesRequest,
  deps: { now?: Date } = {},
): Promise<RelayMessagesResult> {
  const now = deps.now ?? new Date();
  const rawBody = JSON.stringify(request.webhook);

  const parsed = parseItems(rawBody, "message");
  if (!parsed.ok) return { kind: "invalid", issues: parsed.issues };
  const messages = parsed.items.flatMap((item) => (item.kind === "message" ? [item.message] : []));
  if (messages.length === 0) return { kind: "invalid", issues: ["אין הודעות בצרור"] };

  // מספר אחר הוא טעות בהגדרה של אחד הצדדים, ואסור לרשום אותו: כך הודעה למספר העסקי
  // אינה נכנסת לפריסה שמוגדר בה מספר הבדיקה
  const configured = env.whatsappNumber();
  if (!configured || messages.some((message) => message.phoneNumberId !== configured.phoneNumberId)) {
    return { kind: "wrong_number" };
  }
  await ensureWaNumber(configured.phoneNumberId, now);

  const wamids = [...new Set(messages.map((message) => message.wamid))];
  let rows = await loadRows(wamids);
  const recorded = rows.size < wamids.length;
  if (recorded) {
    await recordAndProcess(rawBody, now);
    rows = await loadRows(wamids);
  }

  const missing = wamids.filter((wamid) => !rows.has(wamid));
  const pending = [...rows.values()].filter((row) => row.state === "PENDING");
  if (missing.length > 0 || pending.length > 0) {
    // ה-worker יורד לסריקה ברבע שעה אחרי דקה בלי עבודה. כל שאלה מעירה אותו, וכך ההכרעה
    // רצה כשהשקט של הצרור מסתיים, ולא בסריקה הבאה
    signalJobEnqueued();
    const retryAfterSec =
      missing.length > 0 ? RETRY_AFTER_MIN_SEC : retryAfterSeconds(pending.map((row) => row.nextAttemptAt), now);
    return { kind: "pending", retryAfterSec, recorded };
  }

  const all = [...rows.values()];
  const hinted = all.some((row) => row.outcome === "IGNORED_NO_KEYWORD" && row.reply !== null);
  return {
    kind: "decided",
    mode: whatsappIntakeMode(),
    messages: wamids.map((wamid) => {
      const row = rows.get(wamid);
      if (!row) throw new Error("relay: הודעה שהוכרעה ואינה ביומן");
      return { id: wamid, ...relayVerdictOf(row, hinted) };
    }),
    recorded,
  };
}

async function loadRows(wamids: readonly string[]) {
  const rows = await db.waMessage.findMany({
    where: { wamid: { in: [...wamids] }, direction: "INBOUND" },
    select: {
      wamid: true,
      type: true,
      state: true,
      outcome: true,
      shadow: true,
      nextAttemptAt: true,
      reply: { select: { id: true } },
    },
  });
  return new Map(rows.map((row) => [row.wamid ?? "", row]));
}

/**
 * שומר את הגוף ומפענח אותו מיד, כדי שההכרעות הזולות (שולח לא מורשה, סוג שאינו נקלט)
 * יחזרו כבר בתשובה הזו. הג׳וב `WA_EVENT` שנוצר עם הגוף הוא הגיבוי: כשל בפענוח כאן
 * משאיר את הגוף שמור, והשירות מקבל "ממתין" ושואל שוב.
 */
async function recordAndProcess(rawBody: string, now: Date): Promise<void> {
  // שאלה חוזרת כשהפענוח הקודם עוד לא הושלם: אותו גוף אינו נשמר פעם שנייה
  const existing = await db.waWebhookEvent.findFirst({
    where: { processedAt: null, body: rawBody },
    select: { id: true },
  });
  const webhookEventId = existing?.id ?? (await recordWebhookEvent(rawBody)).eventId;
  try {
    await processWebhookEvent({ webhookEventId }, { now });
  } catch (error) {
    captureError(error, { fingerprint: ["intake-relay-process"], tags: { webhookEventId } });
  }
}

// ─────────────────────────────── statuses ───────────────────────────────

export type RelayStatusesResult = { kind: "invalid"; issues: string[] } | { kind: "recorded"; applied: number; ignored: number };

/**
 * מצב המסירה של התשובות שהמערכת שלחה. סטטוס על הודעה שאינה שלה, או על מספר אחר, אינו
 * שגיאה: השירות מעביר כל מה שאינו שלו, והמערכת מחילה רק את מה שמתאים להודעות שלה.
 */
export async function relayWhatsappStatuses(request: RelayStatusesRequest): Promise<RelayStatusesResult> {
  const parsed = parseItems(JSON.stringify(request.webhook), "status");
  if (!parsed.ok) return { kind: "invalid", issues: parsed.issues };
  const statuses = parsed.items.flatMap((item) => (item.kind === "status" ? [item.status] : []));
  if (statuses.length === 0) return { kind: "invalid", issues: ["אין סטטוסים בבקשה"] };

  const phoneNumberId = env.whatsappPhoneNumberId();
  let applied = 0;
  let ignored = 0;
  for (const status of statuses) {
    const count = status.phoneNumberId === phoneNumberId ? await applyStatus(status) : 0;
    if (count > 0) applied += count;
    else ignored += 1;
  }
  return { kind: "recorded", applied, ignored };
}

// ─────────────────────────────── הפענוח ───────────────────────────────

/**
 * הפריטים של ה-webhook, כשכולם מהסוג שהנתיב מקבל. כל דבר אחר הוא הפרה של החוזה
 * (400): הודעה בבקשת סטטוסים, סטטוס בבקשת הודעות, שדה אחר, או פריט שאינו במבנה של Meta.
 */
function parseItems(
  rawBody: string,
  expected: "message" | "status",
): { ok: true; items: WebhookItem[] } | { ok: false; issues: string[] } {
  let items: WebhookItem[];
  try {
    items = parseWebhook(rawBody);
  } catch (error) {
    if (error instanceof WebhookParseError) return { ok: false, issues: [error.message] };
    throw error;
  }
  const issues = items.flatMap((item) => {
    if (item.kind === expected) return [];
    if (item.kind === "invalid") return [`${item.field}: ${item.reason}`];
    if (item.kind === "other") return [`שדה ${item.field} אינו חלק מהבקשה`];
    return [item.kind === "message" ? "הודעה אינה חלק מהבקשה" : "סטטוס אינו חלק מהבקשה"];
  });
  return issues.length > 0 ? { ok: false, issues } : { ok: true, items };
}

