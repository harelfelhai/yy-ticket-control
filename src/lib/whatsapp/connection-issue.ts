/**
 * תקלה בהרשאה של המערכת לשלוח מהמספר — מה מסך 17 אומר למנהל (אפיון 1.5, טבלת
 * ההודעות במסך), ומה שמור ב-`WaNumber.lastError`.
 *
 * **נשמר קוד, לא נוסח.** הנוסח נגזר מהקוד בזמן התצוגה (`he.whatsappAdmin.issue`),
 * מאותו נימוק של מטען הג׳ובים שמכיל מזהים בלבד: תיקון ניסוח חל מיד גם על תקלה
 * שכבר נרשמה, וה-he.ts נשאר מקור האמת היחיד לטקסט.
 *
 * כל קוד הוא "תקלה" (`WaNumberStatus.ERROR`). אין כאן כשל חולף מול Meta: בדיקה
 * תקופתית שלא הגיעה לתשובה אינה משנה את המצב, ומדווחת בלוג בלבד.
 */
export type WaIssue =
  /** Graph דחה את הטוקן או את ההרשאה — בוטלו או פגו */
  | { code: "token_revoked" }
  /** המספר אינו קיים עוד בחשבון הוואטסאפ העסקי */
  | { code: "number_missing" }
  /** "תקלה" בלי פירוט מוכר: השגיאה כפי ש-Graph מסר אותה */
  | { code: "check_failed"; error: string };

export type WaIssueCode = WaIssue["code"];

/** `check_failed:Graph החזיר 400 — ...` — הקוד, ואחרי נקודתיים השגיאה */
export function encodeIssue(issue: WaIssue): string {
  return issue.code === "check_failed" ? `${issue.code}:${issue.error}` : issue.code;
}

/**
 * הפענוח ההפוך. ערך שאינו קוד מוכר (למשל שורה מגרסה 1.4, שבה המספר חובר ממסך 17)
 * מוצג כמו שהוא, כ"תקלה בלי פירוט מוכר": גם אז המנהל רואה מה נרשם.
 */
export function decodeIssue(value: string | null | undefined): WaIssue | null {
  if (!value) return null;
  if (value === "token_revoked" || value === "number_missing") return { code: value };
  const prefix = "check_failed:";
  return { code: "check_failed", error: value.startsWith(prefix) ? value.slice(prefix.length) : value };
}
