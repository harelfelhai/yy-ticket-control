// @vitest-environment node
import { describe, expect, it } from "vitest";
import { WaOutcome } from "@/generated/prisma/enums";
import { relayMessagesSchema, relayStatusesSchema } from "@/lib/intake-api/contract";
import { relayVerdictOf, retryAfterSeconds } from "@/lib/whatsapp/relay";

/**
 * מי עונה לשולח על כל הודעה (`docs/intake-relay.md`, טבלת ה-`verdict`), ומתי השירות
 * שואל שוב. הטבלה כאן היא החוזה, ולא העתק של הקוד: תוצאה שעוברת צד נכשלת כאן.
 */

/** מה שהחוזה אומר ש"נענה בידי בקרת פניות" */
const CLAIMED_BY_CONTRACT = [
  "DRAFT_CREATED",
  "DRAFT_CREATED_UNPROCESSED",
  "REPLY_APPLIED",
  "REPLY_STORED_UNPROCESSED",
  "REPLY_NOT_PERMITTED",
  "REPLY_AFTER_DISPATCH",
  "REPLY_AFTER_DELETION",
  "NO_SITE",
];

const live = (outcome: WaOutcome, type = "text") => ({ state: "DONE", outcome, shadow: false, type });

describe("relayVerdictOf — מי עונה על ההודעה", () => {
  it.each(Object.values(WaOutcome))("%s — לפי טבלת החוזה", (outcome) => {
    const expected = CLAIMED_BY_CONTRACT.includes(outcome) ? "claimed" : "declined";
    expect(relayVerdictOf(live(outcome), false)).toEqual({ verdict: expected, outcome });
  });

  it("בצל — הכול חוזר לשירות, ו-outcome מראה מה המערכת הייתה עושה", () => {
    for (const outcome of Object.values(WaOutcome)) {
      expect(relayVerdictOf({ ...live(outcome), shadow: true }, true)).toEqual({ verdict: "declined", outcome });
    }
  });

  it("הצינור מיצה את הניסיונות — declined עם FAILED, גם בלי outcome", () => {
    expect(relayVerdictOf({ state: "FAILED", outcome: null, shadow: false, type: "audio" }, false)).toEqual({
      verdict: "declined",
      outcome: "FAILED",
    });
  });

  it("ההסבר החד-פעמי לוקח את הטקסט וההקלטות, ומשאיר לשירות את התמונות והקבצים", () => {
    const outcome = "IGNORED_NO_KEYWORD";
    expect(relayVerdictOf(live(outcome, "text"), true).verdict).toBe("claimed");
    expect(relayVerdictOf(live(outcome, "audio"), true).verdict).toBe("claimed");
    expect(relayVerdictOf(live(outcome, "image"), true).verdict).toBe("declined");
    expect(relayVerdictOf(live(outcome, "document"), true).verdict).toBe("declined");
    // בלי הסבר — הטקסט חוזר לשירות, והוא עונה לפי הכללים שלו
    expect(relayVerdictOf(live(outcome, "text"), false).verdict).toBe("declined");
  });

  it("ההסבר אינו הופך לבעלים על הודעה שהוכרעה אחרת", () => {
    expect(relayVerdictOf(live("IGNORED_UNSUPPORTED", "sticker"), true).verdict).toBe("declined");
    expect(relayVerdictOf(live("IGNORED_UNAUTHORIZED", "text"), true).verdict).toBe("declined");
  });
});

describe("retryAfterSeconds — מתי לשאול שוב", () => {
  const NOW = new Date("2026-12-22T10:00:00Z");
  const inSec = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

  it("כשהשקט של הצרור מסתיים, ועוד שתי שניות ל-worker", () => {
    expect(retryAfterSeconds([inSec(80)], NOW)).toBe(82);
    expect(retryAfterSeconds([inSec(10), inSec(80), inSec(30)], NOW)).toBe(82);
    expect(retryAfterSeconds([inSec(79.2)], NOW)).toBe(82);
  });

  it("מועד שעבר, או שאין — 5 שניות, הרצפה של החוזה", () => {
    expect(retryAfterSeconds([inSec(-600)], NOW)).toBe(5);
    expect(retryAfterSeconds([null], NOW)).toBe(5);
    expect(retryAfterSeconds([], NOW)).toBe(5);
  });

  it("הכרעה שנדחתה לשעות — לא יותר מ-5 דקות, התקרה של החוזה", () => {
    expect(retryAfterSeconds([inSec(6 * 3600)], NOW)).toBe(300);
  });
});

describe("המעטפת של הבקשות", () => {
  const webhook = { object: "whatsapp_business_account", entry: [] };

  it("שאלה על צרור: גרסה 1, מזהה צרור ואובייקט webhook", () => {
    expect(relayMessagesSchema.safeParse({ version: 1, burstId: "b1", webhook }).success).toBe(true);
    // שדה נוסף במעטפת אינו שובר: החוזה יכול לגדול
    expect(relayMessagesSchema.safeParse({ version: 1, burstId: "b1", webhook, extra: true }).success).toBe(true);
  });

  it.each([
    ["גרסה אחרת", { version: 2, burstId: "b1", webhook }],
    ["בלי מזהה צרור", { version: 1, webhook }],
    ["מזהה ריק", { version: 1, burstId: "  ", webhook }],
    ["webhook כמחרוזת", { version: 1, burstId: "b1", webhook: JSON.stringify(webhook) }],
    ["webhook כרשימה", { version: 1, burstId: "b1", webhook: [webhook] }],
  ])("נדחית: %s", (_name, body) => {
    expect(relayMessagesSchema.safeParse(body).success).toBe(false);
  });

  it("סטטוסים: גרסה 1 ואובייקט webhook, בלי מזהה צרור", () => {
    expect(relayStatusesSchema.safeParse({ version: 1, webhook }).success).toBe(true);
    expect(relayStatusesSchema.safeParse({ version: 1, webhook: "x" }).success).toBe(false);
  });
});
