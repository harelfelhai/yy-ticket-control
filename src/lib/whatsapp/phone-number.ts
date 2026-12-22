import { WaApiError } from "./errors";
import { type GraphConfig, graphJson } from "./graph";

/**
 * הפרטים של המספר כפי ש-Meta מוסרת אותם — מה שמסך 17 מציג (אפיון 1.5).
 *
 * **זו גם הבדיקה התקופתית** (`services/wa-number.ts`, כל 6 שעות): הבקשה נעשית בטוקן
 * של המערכת, ולכן תשובה מוכיחה שההרשאה בתוקף ושהמספר קיים. טוקן שבוטל או פג חוזר
 * כ-`auth`, ומספר שאינו קיים עוד כ-`not_found` (`errors.ts`).
 */
export interface WaPhoneNumberInfo {
  id: string;
  /** המספר כפי שמוצג, למשל `+972 55-251-3128`. ריק כש-Meta לא מסרה. */
  displayPhone: string;
  /** השם העסקי שמוצג בוואטסאפ, או null */
  verifiedName: string | null;
}

const FIELDS = "id,display_phone_number,verified_name";

export async function getPhoneNumber(config: GraphConfig, phoneNumberId: string): Promise<WaPhoneNumberInfo> {
  const raw = await graphJson<unknown>(config, `${encodeURIComponent(phoneNumberId)}?fields=${FIELDS}`);
  const item = raw as { id?: unknown; display_phone_number?: unknown; verified_name?: unknown } | null;
  if (!item || typeof item.id !== "string" || !item.id) {
    throw new WaApiError("Graph החזיר מספר בלי מזהה", "permanent");
  }
  return {
    id: item.id,
    displayPhone: typeof item.display_phone_number === "string" ? item.display_phone_number : "",
    verifiedName: typeof item.verified_name === "string" && item.verified_name ? item.verified_name : null,
  };
}
