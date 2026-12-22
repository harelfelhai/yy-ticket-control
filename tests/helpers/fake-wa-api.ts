import { createHash } from "node:crypto";
import type { WaApi } from "@/lib/whatsapp/api";
import { WaApiError } from "@/lib/whatsapp/errors";
import type { MediaDownload } from "@/lib/whatsapp/media";
import type { WaPhoneNumberInfo } from "@/lib/whatsapp/phone-number";
import type { SendTextInput } from "@/lib/whatsapp/send";

/**
 * וואטסאפ בזיכרון שמממש את `WaApi` — לכל בדיקה של הצינור (W4 ואילך).
 *
 * **אין כאן רשת, ואי אפשר להוסיף אותה בלי לשנות את הקובץ** — אותו עיקרון כמו
 * `fake-mail-source.ts`. המספר העסקי אמיתי ומשמש את הצוות, ובדיקה ש"נגעה בטעות"
 * בשליחה הייתה שולחת הודעה לאדם.
 *
 * **הכשל הוא חצי מהתפקיד.** `failSend`, `failMedia` ו-`failPhoneNumber` מחזירים
 * `WaApiError` מסווג, כדי שהבדיקות יעברו גם במסלול הדחייה (`transient`), העצירה
 * (`auth`), המספר שנעלם (`not_found`) וההכרעה (`permanent`, למשל 131047) — מימוש
 * שיודע רק להצליח משאיר אותם בלי כיסוי.
 */

/** המספר שהבדיקות מגדירות בסביבה, כשאינן מביאות משלהן */
export const FAKE_PHONE_NUMBER_ID = "300000000000009";

export interface FakeMedia {
  bytes: Buffer;
  mimeType: string;
}

export interface FakeWaApi extends WaApi {
  /** כל הודעה שנשלחה, לפי הסדר */
  sent: (SendTextInput & { wamid: string })[];
  /** כל מזהה מדיה שהתבקש, לפי הסדר */
  mediaRequests: string[];
  /** כל מספר שנקרא מ-Meta (הבדיקה התקופתית), לפי הסדר */
  phoneNumberRequests: string[];
}

export function fakeWaApi(
  options: {
    media?: Record<string, FakeMedia>;
    failSend?: (input: SendTextInput) => WaApiError | null;
    failMedia?: (mediaId: string) => WaApiError | null;
    /** הפרטים ש-Meta מוסרת על מספר. מספר שאינו כאן מקבל פרטים ברירת מחדל. */
    phoneNumbers?: Record<string, Partial<Omit<WaPhoneNumberInfo, "id">>>;
    failPhoneNumber?: (phoneNumberId: string) => WaApiError | null;
  } = {},
): FakeWaApi {
  const sent: FakeWaApi["sent"] = [];
  const mediaRequests: string[] = [];
  const phoneNumberRequests: string[] = [];

  return {
    sent,
    mediaRequests,
    phoneNumberRequests,
    async getPhoneNumber(phoneNumberId) {
      phoneNumberRequests.push(phoneNumberId);
      const failure = options.failPhoneNumber?.(phoneNumberId);
      if (failure) throw failure;
      const known = options.phoneNumbers?.[phoneNumberId];
      return {
        id: phoneNumberId,
        displayPhone: known?.displayPhone ?? "+972 50-000-0009",
        verifiedName: known?.verifiedName === undefined ? "Y&Y אחזקה" : known.verifiedName,
      };
    },
    async sendText(input) {
      const failure = options.failSend?.(input);
      if (failure) throw failure;
      const wamid = `wamid.sent-${sent.length + 1}`;
      sent.push({ ...input, wamid });
      return { wamid };
    },
    async downloadMedia(mediaId, { maxBytes }): Promise<MediaDownload> {
      mediaRequests.push(mediaId);
      const failure = options.failMedia?.(mediaId);
      if (failure) throw failure;
      const media = options.media?.[mediaId];
      if (!media) throw new Error(`fakeWaApi: אין מדיה ${mediaId} — הבדיקה לא הגדירה אותה`);
      if (media.bytes.byteLength > maxBytes) return { ok: false, reason: "too-large", sizeBytes: media.bytes.byteLength };
      return {
        ok: true,
        media: {
          bytes: media.bytes,
          mimeType: media.mimeType,
          sha256: createHash("sha256").update(media.bytes).digest("hex"),
          sizeBytes: media.bytes.byteLength,
        },
      };
    },
  };
}
