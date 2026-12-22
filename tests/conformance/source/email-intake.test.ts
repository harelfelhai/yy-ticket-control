import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { SRC, sourceFiles, stripComments } from "../../unit/source-scan";

/**
 * §5.ה3 כלל 3 (EM-20) — **המערכת אינה משנה דבר בתיבת הדואר.**
 *
 * התיבה משותפת עם EasyInv, שמשתמש בסטטוס "לא נקרא" כרשימת העבודה שלו.
 * סימון כנקרא, העברה לתיקייה או מחיקה מצדנו היו מעלימים לו חשבונית בלי
 * שאיש יידע. הכלל נאכף בשתי שכבות, ושתיהן נבדקות כאן:
 *
 * 1. **ביכולת:** ההרשאה שמונפקת לתיבה היא `gmail.send` ו-`gmail.readonly`
 *    בלבד — טוקן כזה אינו יכול לשנות הודעה גם אם קוד ינסה.
 * 2. **בקוד:** שום קובץ שמדבר עם Gmail אינו קורא לפעולה משנה. בלי השכבה
 *    הזו, מישהו שירחיב את ההרשאה "כדי לנסות משהו" יגלה שהקוד כבר מוכן לזה.
 *
 * הסריקה היא על קוד המקור **בלי הערות**, כי ההערות כאן מסבירות במפורש מה
 * אסור ולמה.
 */

const SCRIPTS = join(process.cwd(), "scripts");
const SCRIPT = readFileSync(join(SCRIPTS, "gmail-oauth.mts"), "utf8");

/**
 * כל קובץ שמדבר עם Gmail API, עם תוכנו בלי הערות — ב-`src` **וגם**
 * ב-`scripts`.
 *
 * הסקריפטים נכללים מפני שהם רצים מול התיבה האמיתית בידי אדם: ריצת
 * ה-shadow של S5 קוראת את כל התיבה, וקריאה משנה אחת שם שקולה בדיוק
 * לקריאה משנה מתוך האפליקציה.
 */
function gmailFiles(): { path: string; code: string }[] {
  const scripts = readdirSync(SCRIPTS)
    .filter((name) => name.endsWith(".mts") || name.endsWith(".ts"))
    .map((name) => join(SCRIPTS, name));

  return [...sourceFiles(SRC), ...scripts]
    .map((file) => ({
      path: relative(process.cwd(), file).replaceAll("\\", "/"),
      code: stripComments(readFileSync(file, "utf8")),
    }))
    .filter(({ code }) => /gmail\.googleapis\.com/.test(code));
}

describe("§5.ה3 כלל 3 — המערכת אינה משנה דבר בתיבה", () => {
  it("EM-20 — ההרשאה שמונפקת לתיבה היא שליחה וקריאה בלבד", () => {
    const block = SCRIPT.match(/const GMAIL_SCOPES = \[([\s\S]*?)\]/)?.[1] ?? "";
    const scopes = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

    expect(scopes).toEqual([
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.readonly",
    ]);
    // `gmail.modify`, `mail.google.com` (גישה מלאה) ו-`gmail.labels` הם
    // ההיקפים שמתירים שינוי — אף אחד מהם אינו מופיע בסקריפט כקוד.
    expect(stripComments(SCRIPT)).not.toMatch(/gmail\.modify|gmail\.labels|mail\.google\.com\/"|gmail\.insert/);
  });

  it("EM-20 — שום קובץ שמדבר עם Gmail אינו קורא לפעולה משנה", () => {
    const files = gmailFiles();
    // הכיוון החיובי: אם הערוץ יעבור לקובץ שהסריקה אינה מזהה, האיסור לא
    // ייבדק על ריק.
    expect(files.length).toBeGreaterThan(0);

    const violations = files.flatMap(({ path, code }) =>
      [
        /\/(modify|trash|untrash)\b/,
        /batchModify|batchDelete/,
        /addLabelIds|removeLabelIds/,
        /method:\s*["'](DELETE|PUT|PATCH)["']/,
        /\/messages\/import|\/messages\/insert|\/drafts\b|\/labels\b|\/filters\b/,
      ]
        .filter((pattern) => pattern.test(code))
        .map((pattern) => `${path} — ${pattern}`),
    );
    expect(violations).toEqual([]);
  });
});

/**
 * **שרת שבדיקות מרימות לעולם אינו מגיע לתיבה האמיתית.**
 *
 * Next טוען את `.env.local` של המכונה בעצמו, ולכן קונפיג שלא מאפס את
 * משתני Gmail היה מריץ את החבילה מול התיבה המשותפת — שולח מיילים אמיתיים,
 * ומ-1.3 גם קורא אותה ועונה לשולחים. האיפוס יושב במקום אחד
 * (`e2e/server-env.ts`), והבדיקה מוודאת שאף קונפיג אינו מדלג עליו — כולל
 * קונפיג שיתווסף בעתיד.
 */
describe("שרתי הבדיקות מנותקים מהתיבה", () => {
  const ROOT = process.cwd();
  const configs = [
    ...readdirSync(ROOT).filter((name) => /^playwright.*\.config\.ts$/.test(name)),
    ...readdirSync(join(ROOT, "conformance"))
      .filter((name) => /^playwright.*\.config\.ts$/.test(name))
      .map((name) => `conformance/${name}`),
  ];

  it("כל קונפיג של Playwright פורש את MAIL_ISOLATION_ENV לתוך סביבת השרת", () => {
    expect(configs.length).toBeGreaterThanOrEqual(3);
    for (const config of configs) {
      const code = stripComments(readFileSync(join(ROOT, config), "utf8"));
      expect(code, config).toMatch(/\.\.\.MAIL_ISOLATION_ENV/);
    }
  });

  it("האיפוס מכסה את כל משתני הערוצים ש-env.ts קורא — מייל, וואטסאפ ושירות הקליטה", () => {
    const isolation = readFileSync(join(ROOT, "e2e", "server-env.ts"), "utf8");
    const envSource = stripComments(readFileSync(join(SRC, "lib", "env.ts"), "utf8"));
    const channelVars = [
      ...envSource.matchAll(/optional\("((?:GMAIL|NOTIFY|EMAIL_INTAKE|WHATSAPP|INTAKE_API)_[A-Z_]+)"\)/g),
    ].map((match) => match[1]);
    expect(channelVars).toContain("WHATSAPP_ACCESS_TOKEN");
    expect(channelVars).toContain("INTAKE_API_ENABLED");
    for (const name of channelVars) {
      // המספר מוגדר למזהה של הבדיקות ולא מאופס (ראו server-env.ts): בלי הטוקן, שמאופס,
      // אין לו שום דרך לפנות החוצה
      if (name === "WHATSAPP_PHONE_NUMBER_ID") expect(isolation, name).toContain(`${name}: WA_PHONE_NUMBER_ID`);
      else expect(isolation, name).toContain(`${name}: ""`);
    }
  });
});
