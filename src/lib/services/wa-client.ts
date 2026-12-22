import { AiRequestError } from "@/lib/ai/gemini";
import { env } from "@/lib/env";
import { type WaApi, graphWaApi } from "@/lib/whatsapp/api";
import { WaApiError } from "@/lib/whatsapp/errors";
import { reportWaIssue } from "./wa-number";

/**
 * וואטסאפ בשם המערכת — לקליטה (`wa-intake.ts`), להודעת האישור (`wa-reply.ts`) ולבדיקה
 * התקופתית (`wa-number.ts`).
 *
 * **הטוקן הוא של המערכת**, מהסביבה (`WHATSAPP_ACCESS_TOKEN`, §7 שורה 121), ונפרד משל
 * שירות הקליטה שמחזיק את המספר: ביטול של אחד אינו נוגע בשני. הוא נקרא ממש לפני
 * הבקשה ונשלח בכותרת בלבד, ולעולם אינו נכנס ללוג או להודעת שגיאה (`graph.ts`).
 */

/**
 * ה-API של המערכת. `injected` — מימוש מזויף בבדיקה (`tests/helpers/fake-wa-api.ts`),
 * שאינו צריך טוקן.
 *
 * הודעה שהגיעה לעיבוד עברה בנתיב שדורש את ההגדרה (`/api/intake/v1/whatsapp/messages`),
 * ולכן הגדרה שחסרה כאן היא שינוי במשתני הסביבה מאז, ודורשת אדם: הכשל רועש.
 */
export function waApi(injected?: WaApi): WaApi {
  if (injected) return injected;
  const config = env.whatsappNumber();
  if (!config) throw new Error("וואטסאפ: המספר אינו מוגדר בסביבה (WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN)");
  return graphWaApi({ token: config.accessToken, version: env.whatsappGraphVersion(), host: env.whatsappGraphHost() });
}

/**
 * מה עושים עם כשל של שירות חיצוני בעיבוד הודעה — **מה הצינור יעשה**, לא מה קרה.
 *
 * - `defer` — לנסות שוב אחר כך: רשת, הגבלת קצב, תקלה אצל הספק, ומנוע AI שאינו
 *   זמין (כולל מפתח שגוי — הדחייה מגיעה ל-Sentry אחרי כמה ניסיונות).
 * - `skip` — הקובץ אינו (מדיה שפגה אחרי 7 ימים, בקשה שנדחתה לגופה): ממשיכים בלעדיו,
 *   והסיבה נרשמת על הקובץ.
 *
 * **טוקן שבוטל נזרק**, אחרי שהמספר עבר ל"תקלה": אין דחייה שתפתור אותו, ומה שדורש
 * את Meta שותק עד שהטוקן יוחלף — זה בדיוק מה שמסך 17 והבאנר בלוח אומרים למנהל.
 */
export async function onExternalFailure(error: unknown, numberId: string): Promise<"defer" | "skip"> {
  if (error instanceof WaApiError) {
    if (error.kind === "transient") return "defer";
    if (error.kind === "auth") {
      await reportWaIssue(numberId, { code: "token_revoked" });
      throw error;
    }
    return "skip";
  }
  // תשובה פגומה (`malformed`) נדחית ואינה נבלעת: התמלול (`ask`) אינו מייצר אותה היום,
  // ואם ייצר — הקלטה שלא הובנה אינה "לא נאמרה המילה"
  if (error instanceof AiRequestError) return error.kind === "permanent" ? "skip" : "defer";
  throw error;
}
