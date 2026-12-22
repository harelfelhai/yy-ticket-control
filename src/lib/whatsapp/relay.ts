import type { WaOutcome } from "@/generated/prisma/enums";
import { RETRY_AFTER_MAX_SEC, RETRY_AFTER_MIN_SEC, type RelayVerdict } from "@/lib/intake-api/contract";

/**
 * ההחלטות הטהורות של החוזה עם שירות הקליטה (`docs/intake-relay.md`): מי עונה לשולח על
 * כל הודעה, ומתי השירות שואל שוב. בלי מסד, כמו `decision.ts` ו-`burst.ts`, כדי שהטבלה
 * תיבדק מול החוזה בלי עולם שלם. מי שקורא את היומן ומרכיב את התשובה: `services/wa-relay.ts`.
 */

/** ההכרעה על הודעה אחת: `outcome` של הצינור, או `FAILED` כשהוא מיצה את הניסיונות בלי הכרעה */
export interface RelayDecision {
  id: string;
  verdict: RelayVerdict;
  outcome: WaOutcome | "FAILED";
}

/**
 * **מי עונה לשולח על כל תוצאה.** `Record` ולא רשימה: תוצאה חדשה בצינור לא תתקמפל עד
 * שמישהו יחליט מי עונה עליה, במקום ליפול בשקט לאחד הצדדים.
 *
 * `claimed` — המערכת ענתה או תענה: טיוטה, תגובה שנקלטה או שנענתה, מנהל עבודה בלי אתר.
 * `declined` — המערכת לא תשלח דבר, והשירות ממשיך במסלול הרגיל שלו.
 * `hint` — `claimed` רק כשהמערכת שלחה על הצרור את ההסבר החד-פעמי (§7 שורה 98).
 */
const VERDICT_BY_OUTCOME: Record<WaOutcome, RelayVerdict | "hint"> = {
  IGNORED_DISABLED: "declined",
  IGNORED_BEFORE_ACTIVATION: "declined",
  IGNORED_ECHO: "declined",
  IGNORED_UNSUPPORTED: "declined",
  IGNORED_UNAUTHORIZED: "declined",
  IGNORED_UNIDENTIFIED: "declined",
  IGNORED_NO_KEYWORD: "hint",
  NO_SITE: "claimed",
  DRAFT_CREATED: "claimed",
  DRAFT_CREATED_UNPROCESSED: "claimed",
  REPLY_APPLIED: "claimed",
  REPLY_STORED_UNPROCESSED: "claimed",
  REPLY_NOT_PERMITTED: "claimed",
  REPLY_AFTER_DISPATCH: "claimed",
  REPLY_AFTER_DELETION: "claimed",
};

/** ההסבר החד-פעמי עונה על מה שנכתב ונאמר. תמונות וקבצים חוזרים לשירות, כמסמכים. */
const HINT_ANSWERS_TYPES: ReadonlySet<string> = new Set(["text", "audio"]);

/**
 * ההכרעה על הודעה אחת, כפי שהשירות צריך אותה.
 *
 * - **הצינור מיצה את הניסיונות** (`FAILED`, בלי `outcome`): `declined`, והשירות ממשיך
 *   במסלול הרגיל. המערכת לא תשלח עליה דבר.
 * - **הוכרעה בצל**: `declined` תמיד, ו-`outcome` מראה מה המערכת הייתה עושה. לפי הדגל
 *   שעל השורה ולא לפי המצב עכשיו, כי המצב עשוי להשתנות בין השמירה להכרעה.
 * - **`hinted`**: האם נשלח ההסבר החד-פעמי על אחת מהודעות הצרור.
 */
export function relayVerdictOf(
  row: { state: string; outcome: WaOutcome | null; shadow: boolean; type: string },
  hinted: boolean,
): { verdict: RelayVerdict; outcome: WaOutcome | "FAILED" } {
  if (row.state === "FAILED" || !row.outcome) return { verdict: "declined", outcome: "FAILED" };
  if (row.shadow) return { verdict: "declined", outcome: row.outcome };
  const verdict = VERDICT_BY_OUTCOME[row.outcome];
  if (verdict !== "hint") return { verdict, outcome: row.outcome };
  return { verdict: hinted && HINT_ANSWERS_TYPES.has(row.type) ? "claimed" : "declined", outcome: row.outcome };
}

/**
 * מתי לשאול שוב: כשהשקט של ההודעה האחרונה בצרור מסתיים (`nextAttemptAt`), ועוד שתי
 * שניות ל-worker. מועד שעבר, או שאין, הוא 5 שניות. התקרה של החוזה היא 5 דקות, גם
 * כשההכרעה נדחתה לזמן ארוך יותר (תמלול שאינו זמין).
 */
export function retryAfterSeconds(waits: readonly (Date | null)[], now: Date): number {
  const latest = Math.max(now.getTime(), ...waits.map((at) => at?.getTime() ?? 0));
  const seconds = Math.ceil((latest - now.getTime()) / 1000) + 2;
  return Math.min(RETRY_AFTER_MAX_SEC, Math.max(RETRY_AFTER_MIN_SEC, seconds));
}
