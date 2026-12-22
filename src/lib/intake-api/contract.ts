import { z } from "zod";

/**
 * המעטפת של הבקשות משירות הקליטה (`docs/intake-relay.md`). הסכמה בודקת את המעטפת
 * בלבד. את אובייקט ה-webhook שבתוכה מפענח `parseWebhook`, אותו פענוח שעובר על כל
 * הודעה, כדי שלא יהיו שני תיאורים של המבנה של Meta.
 *
 * שדות נוספים במעטפת אינם שגיאה: גרסה 1 של החוזה יכולה לגדול בלי לשבור את הצד השני.
 * `version` אחר כן נדחה, כי הוא אומר שהצדדים מדברים בשני חוזים.
 */

/** אובייקט ה-payload של Meta כמו שהגיע לשירות. אובייקט, לא מחרוזת. */
const webhookPayload = z.record(z.string(), z.unknown());

/** `POST /api/intake/v1/whatsapp/messages`: שאלה על צרור */
export const relayMessagesSchema = z.object({
  version: z.literal(1),
  /** המזהה של הצרור בשירות: ליומן ולהצלבה בלבד */
  burstId: z.string().trim().min(1).max(200),
  webhook: webhookPayload,
});
export type RelayMessagesRequest = z.infer<typeof relayMessagesSchema>;

/** `POST /api/intake/v1/whatsapp/statuses`: מצב המסירה של התשובות */
export const relayStatusesSchema = z.object({
  version: z.literal(1),
  webhook: webhookPayload,
});
export type RelayStatusesRequest = z.infer<typeof relayStatusesSchema>;

/** `Retry-After` בתשובת "ממתין": לא פחות מ-5 שניות ולא יותר מ-5 דקות (החוזה) */
export const RETRY_AFTER_MIN_SEC = 5;
export const RETRY_AFTER_MAX_SEC = 300;

/** מי עונה לשולח על הודעה: בקרת פניות (`claimed`), או השירות במסלול הרגיל שלו (`declined`) */
export type RelayVerdict = "claimed" | "declined";
