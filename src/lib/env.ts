/**
 * קריאת משתני סביבה במקום אחד, עם כשל מוקדם וברור.
 *
 * הכלל: משתנה חסר מפיל את השרת בעלייה עם הודעה שאומרת מה חסר, ולא מייצר
 * התנהגות שקטה ושגויה בזמן ריצה. משתנה שנקרא ישירות מ-`process.env` בתוך
 * לוגיקה עסקית הוא באג שמתגלה רק בפרודקשן, כשמישהו כבר סומך על המערכת.
 *
 * הפונקציות עצלות (ולא קבועים ברמת המודול) כדי שקובץ בדיקה שאינו נוגע
 * ב-R2 או ב-AI לא ייכשל רק משום שהמפתחות האלה לא מוגדרים אצלו.
 */

import { normalizeEmail, normalizePhone } from "@/lib/normalize";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`משתנה הסביבה ${name} אינו מוגדר. ראה .env.example`);
  }
  return value;
}

/**
 * `NODE_ENV === "production"` במקום אחד.
 *
 * פונקציה ברמת המודול ולא `env.isProduction()` פנימי: הפניה ל-`env` מתוך
 * האתחול של `env` עצמו הופכת את הטיפוס שלו ל-`any` בשקט — אותו שיקול
 * שמתועד ב-`gmailApi` למטה.
 */
function isProductionEnv(): boolean {
  return process.env.NODE_ENV === "production";
}

/** אורך מינימלי למפתח הצפנת העוגייה. iron-session דורש 32 תווים לפחות. */
const SESSION_SECRET_MIN_LENGTH = 32;

/** ההגדרה של ה-API לשירות הקליטה (`env.intakeApi`) */
export interface IntakeApiConfig {
  /** null — חסר בהגדרה: כל בקשה נענית ב-500 */
  audience: string | null;
  /** המיילים של ה-service accounts המורשים, באותיות קטנות */
  callers: string[];
}

export const env = {
  databaseUrl: () => required("DATABASE_URL"),

  sessionSecret: () => {
    const secret = required("SESSION_SECRET");
    if (secret.length < SESSION_SECRET_MIN_LENGTH) {
      throw new Error(
        `SESSION_SECRET חייב להיות באורך ${SESSION_SECRET_MIN_LENGTH} תווים לפחות`,
      );
    }
    return secret;
  },

  /** הבסיס לקישורי הקסם שנשלחים לקבלנים — חייב להיות כתובת שהם יכולים לפתוח */
  appBaseUrl: () => required("APP_BASE_URL"),

  /**
   * מפתח Resend וכתובת השולח.
   *
   * אופציונליים בכוונה: בלעדיהם המערכת כותבת את המייל ללוג במקום לשלוח,
   * וכל צינור השליחה נשאר ניתן להרצה בפיתוח ובבדיקות בלי חשבון חיצוני
   * ובלי לשלוח דואר לאיש. בפרודקשן ההיעדר שלהם הוא כשל — ראה
   * `selectEmailTransport`.
   */
  gmailUser: () => optional("GMAIL_USER"),
  gmailAppPassword: () => optional("GMAIL_APP_PASSWORD"),
  /**
   * כתובת השולח. אופציונלית — ברירת המחדל היא `GMAIL_USER` עצמו.
   *
   * ‏Gmail מתיר לשלוח רק מהחשבון המאומת (או מכתובת שהוגדרה בו כ-alias),
   * ולכן ערך אחר כאן אינו "עיצוב" אלא דרך להיכשל. היא נשארת נפרדת מפני
   * ששם תצוגה מותר — `"בקרת פניות Y&Y <...@gmail.com>"`.
   */
  notifyFromEmail: () => optional("NOTIFY_FROM_EMAIL"),

  /**
   * ערוץ Gmail **מעל HTTPS** — הצירוף שמחליף את SMTP בפרודקשן.
   *
   * **למה זה קיים בכלל.** נמדד מתוך הקונטיינר של Railway ב-7.9.2026: חיבור
   * TCP אל 25, 465 ו-587 נבלע בשקט ל-8 שניות אל **כל** מארח שנוסה — Gmail,
   * Gmail relay, ה-MX של גוגל ו-SendGrid — בעוד ש-`www.google.com:443` נענה
   * ב-16ms. כלומר יציאה ב-IPv4 תקינה לגמרי, וכלל firewall מפיל חבילות SMTP.
   * `gmail.googleapis.com` מדבר 443 ולכן עובר.
   *
   * **כול-או-כלום כמו `r2()`.** שלושה ערכים: מזהה הלקוח, הסוד, ו-refresh
   * token של חשבון השליחה. חסר אחד מהם → הערוץ אינו קיים, ו-
   * `selectEmailTransport` נופל ל-SMTP או נכשל ברעש (בפרודקשן).
   *
   * **`GOOGLE_CLIENT_ID`/`SECRET` משותפים עם ההתחברות ואינם משוכפלים.** זו
   * אותה אפליקציה מול גוגל, ושני מפתחות נוספים היו שני מקורות אמת לאותו
   * דבר. מה שנפרד הוא ה-refresh token, שהוא **הרשאה של חשבון מסוים** לשלוח
   * בשמו — ואין לו שום קשר להתחברות של משתמשי המערכת. הוספת ה-scope
   * `gmail.send` כאן אינה משנה דבר במסך ההתחברות: ה-scopes שנשלחים שם
   * נקבעים בכתובת ההרשאה, לא ברישום הלקוח.
   */
  gmailApi: () => {
    // שלושת ה-`optional` נקראים כאן ולא דרך `googleOauth()`: הפניה ל-`env`
    // מתוך האתחול של `env` עצמו הופכת את הטיפוס שלו ל-`any` בשקט.
    const clientId = optional("GOOGLE_CLIENT_ID");
    const clientSecret = optional("GOOGLE_CLIENT_SECRET");
    const refreshToken = optional("GMAIL_REFRESH_TOKEN");

    if (!clientId || !clientSecret || !refreshToken) return undefined;
    return { clientId, clientSecret, refreshToken };
  },

  /**
   * **הדגל שמפעיל את קליטת הפניות במייל (1.3)** — כבוי כל עוד לא נאמר אחרת.
   *
   * שני תנאים, ולא אחד:
   *
   * 1. `EMAIL_INTAKE_ENABLED=1` — ההסכמה המפורשת להתחיל לקרוא את התיבה.
   *    השוואה ל-`"1"` בדיוק, כמו `MEDIA_STORAGE=local`: `"true"`, `"yes"`
   *    ו-`"0"` אינם מדליקים יכולת שעונה לאנשים אמיתיים בטעות הקלדה.
   * 2. **פרודקשן, או ויתור מפורש** (`EMAIL_INTAKE_NONPROD=1`). זה השומר
   *    שמונע את התאונה הצפויה: מפתח שמעתיק את משתני הפרודקשן ל-`.env.local`
   *    כדי לשחזר באג מקבל יחד איתם את `GMAIL_REFRESH_TOKEN` של התיבה
   *    המשותפת, ומרגע זה שרת הפיתוח שלו קורא דואר אמיתי, פותח טיוטות בבסיס
   *    הפיתוח **ועונה לשולחים**. הדגל לבדו אינו מספיק כדי שזה יקרה — צריך
   *    לומר את זה פעמיים.
   *
   * בדיקות ו-E2E מאפסים את שלושת המשתנים (`e2e/server-env.ts`), ולכן שרת
   * שבדיקה מרימה לעולם אינו נוגע בתיבה.
   */
  emailIntakeEnabled: (): boolean =>
    optional("EMAIL_INTAKE_ENABLED") === "1" &&
    (isProductionEnv() || optional("EMAIL_INTAKE_NONPROD") === "1"),

  /**
   * רשימת כתובות לפיילוט — **חיתוך** מעל רשימת המשתמשים המורשים, לא תוספת.
   *
   * ריקה (ברירת המחדל) פירושה "בלי פיילוט": כל המשתמשים המורשים נקלטים.
   * כשהיא מלאה, רק מי שנמצא בה **וגם** רשאי לפתוח פנייה במייל נקלט — כך
   * העלייה לאוויר נעשית על שולח אחד או שניים בלי לגעת בהרשאות של אף אחד.
   *
   * הכתובות מנורמלות באותה פונקציה שמנרמלת כתובת של משתמש
   * (`normalizeEmail`), אחרת `"Dani@Gmail.com"` בסביבה לא היה מתאים ל-
   * `"dani@gmail.com"` בבסיס הנתונים, והפיילוט היה נראה כמי שאינו קולט דבר.
   */
  emailIntakePilotAddresses: (): string[] => {
    const raw = optional("EMAIL_INTAKE_PILOT_ADDRESSES");
    if (!raw) return [];

    // Set: פסיק כפול או אותה כתובת פעמיים הם שגיאת הקלדה, לא שני שולחים.
    return [...new Set(raw.split(",").map(normalizeEmail).filter(Boolean))];
  },

  /**
   * **ה-API לשירות הקליטה של העסק** (`docs/intake-relay.md`, אפיון 1.5) — undefined
   * כשהדגל כבוי, ואז כל נתיב ב-`/api/intake/v1` מחזיר 404.
   *
   * `INTAKE_API_AUDIENCE` הוא כתובת הבסיס של המערכת בדיוק כמו שהשירות מבקש אותה: ה-aud
   * של טוקן הזהות. חסר — כל בקשה נענית ב-500, כי הגדרה שגויה אינה אישור.
   * `INTAKE_API_CALLERS` — ה-service accounts שרשאים לקרוא, מופרדים בפסיקים.
   */
  intakeApi: (): IntakeApiConfig | undefined => {
    if (optional("INTAKE_API_ENABLED") !== "1") return undefined;
    const audience = optional("INTAKE_API_AUDIENCE")?.trim().replace(/\/+$/, "") || null;
    const callers = (optional("INTAKE_API_CALLERS") ?? "")
      .split(",")
      .map(normalizeEmail)
      .filter((entry) => entry.includes("@"));
    return { audience, callers: [...new Set(callers)] };
  },

  /**
   * **הצד של Meta לקליטת הוואטסאפ (1.4)** — כול-או-כלום, או undefined.
   *
   * `WHATSAPP_APP_SECRET` מאמת את החתימה של כל משלוח webhook, ו-
   * `WHATSAPP_VERIFY_TOKEN` עונה לאימות של כתובת ה-webhook. בלי אחד מהם אין
   * דרך לדעת שמשלוח בא מ-Meta, ולכן ה-route מחזיר 404 ואינו מקבל דבר — זה
   * המצב בפיתוח ובבדיקות (`e2e/server-env.ts` מאפס את שניהם).
   *
   * `WHATSAPP_GRAPH_VERSION` — גרסת ה-Graph API בכל הקריאות, במקום אחד.
   * ה-Dashboard מציג v26.0 ל-webhook; הקריאות נבדקו בספייק על v25.0.
   */
  whatsapp: () => {
    const appSecret = optional("WHATSAPP_APP_SECRET");
    const verifyToken = optional("WHATSAPP_VERIFY_TOKEN");
    if (!appSecret || !verifyToken) return undefined;
    return { appSecret, verifyToken, graphVersion: optional("WHATSAPP_GRAPH_VERSION") ?? "v25.0" };
  },

  /**
   * **חלון החיבור של Meta (Embedded Signup, מסך 17)** — כול-או-כלום, או undefined.
   *
   * `WHATSAPP_APP_ID` נדרש ל-SDK בדפדפן ולהחלפת הקוד בטוקן, ו-`WHATSAPP_CONFIG_ID`
   * הוא הקונפיגורציה שבוחרת את סוג החיבור — המספר שנשאר באפליקציה בטלפון. שניהם
   * **אינם סודות** (הדפדפן מקבל אותם), אבל הם מזהים, ולכן אינם בריפו הציבורי.
   * בלעדיהם, או בלי `whatsapp()`, אין "חבר מספר": החלפת הקוד דורשת גם את הסוד.
   */
  whatsappSignup: () => {
    const appId = optional("WHATSAPP_APP_ID");
    const configId = optional("WHATSAPP_CONFIG_ID");
    if (!appId || !configId) return undefined;
    return { appId, configId };
  },

  /**
   * **הדגל שמפעיל את קליטת הוואטסאפ (1.4)** — באותם שני תנאים של המייל
   * (`emailIntakeEnabled`), ומאותו נימוק: `WHATSAPP_INTAKE_ENABLED=1`, **וגם**
   * פרודקשן או ויתור מפורש (`WHATSAPP_INTAKE_NONPROD=1`). מפתח שמעתיק את משתני
   * הפרודקשן לשרת הפיתוח אינו אמור להתחיל לקלוט — ובהמשך לענות — מהמספר העסקי.
   *
   * כבוי: ה-webhook עדיין מאמת ורושם, וכל הודעה מקבלת `IGNORED_DISABLED` (§7
   * שורה 103) — הודעה שהגיעה כשהקליטה כבויה אינה נקלטת גם בדיעבד.
   */
  whatsappIntakeEnabled: (): boolean =>
    optional("WHATSAPP_INTAKE_ENABLED") === "1" &&
    (isProductionEnv() || optional("WHATSAPP_INTAKE_NONPROD") === "1"),

  /**
   * **האם הקליטה מבצעת את מה שהכריעה** — `WHATSAPP_INTAKE_MODE=live`. כל ערך אחר,
   * וגם היעדרו, הוא `shadow`: ההכרעה נרשמת, ואין טיוטה ואין הודעה לשולח.
   *
   * ברירת המחדל היא הזהירה בכוונה. מעבר ל-live הוא החלטה (W9: כמה ימים של shadow
   * על המספר האמיתי, ואז פיילוט), וטעות הקלדה בערך אינה אמורה להתחיל לענות לאנשים.
   */
  whatsappIntakeMode: (): "shadow" | "live" => (optional("WHATSAPP_INTAKE_MODE") === "live" ? "live" : "shadow"),

  /**
   * כתובת חלופית ל-Graph API — **לבדיקה מקומית בלבד**, מול שרת מדומה. בפרודקשן
   * המשתנה אינו נקרא כלל: הטוקן של העסק נשלח לכתובת הזו, ומשתנה שהועתק בטעות לא
   * יכול להפנות אותו לשום מקום מלבד Meta.
   */
  whatsappGraphHost: (): string | undefined => (isProductionEnv() ? undefined : optional("WHATSAPP_GRAPH_HOST")),

  /**
   * טלפונים לפיילוט — **חיתוך** מעל המשתמשים המורשים, כמו
   * `emailIntakePilotAddresses`. ריקה — בלי פיילוט. מנורמלים ב-`normalizePhone`,
   * הצורה שבה הטלפון שמור בכרטיס.
   */
  whatsappPilotPhones: (): string[] => {
    const raw = optional("WHATSAPP_INTAKE_PILOT_PHONES");
    if (!raw) return [];
    return [...new Set(raw.split(",").map(normalizePhone).filter(Boolean))];
  },

  /**
   * הגדרות Cloudflare R2, או undefined אם אינן מלאות.
   *
   * הכול-או-כלום מכוון: שלושה מפתחות מתוך ארבעה אינם "כמעט מוגדר" אלא
   * תקלה שתתגלה רק בהעלאה הראשונה, אצל מנהל שעומד בשטח עם תמונה ביד.
   */
  r2: () => {
    const accountId = optional("R2_ACCOUNT_ID");
    const accessKeyId = optional("R2_ACCESS_KEY_ID");
    const secretAccessKey = optional("R2_SECRET_ACCESS_KEY");
    const bucket = optional("R2_BUCKET");

    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return undefined;
    return { accountId, accessKeyId, secretAccessKey, bucket };
  },

  /**
   * ויתור מפורש על אחסון בענן גם בבנייה של פרודקשן.
   *
   * קיים כדי להבדיל בין "שכחתי להגדיר R2" לבין "החלטתי שהקבצים על הדיסק".
   * ההבדל הזה חייב להיאמר בסביבה ולא להיות מנוחש — ראה `selectStorage`.
   */
  forceLocalStorage: () => optional("MEDIA_STORAGE") === "local",

  /**
   * ויתור מפורש על יעד גיבוי בענן גם בבנייה של פרודקשן — המקבילה של
   * `MEDIA_STORAGE=local` לגיבוי הלילי. נועד להתקנת פיתוח על אירוח חינמי בלי
   * R2, ושם הגיבוי נמחק עם הקונטיינר וזו הכוונה. ראה `selectBackupStore`.
   */
  forceLocalBackup: () => optional("BACKUP_STORAGE") === "local",

  /**
   * זריעת נתוני ההתחלה בעליית השרת (`src/lib/seed.ts`), כשאין דרך אחרת
   * להריץ אותה: אירוח בלי shell ובלי גישה ציבורית לבסיס. `"1"` בדיוק, כמו
   * שאר הדגלים — הסכמה מפורשת, לא טעות הקלדה.
   */
  seedOnBoot: () => optional("SEED_ON_BOOT") === "1",

  /**
   * פרטי משתמש המנהל שה-seed יוצר. כולם אופציונליים: בלי טלפון — `0500000000`,
   * בלי שם — "מנהל ראשי", בלי סיסמה — אקראית שמודפסת פעם אחת. האימייל נדרש
   * למי שמתחבר באימייל (או עם Google, אחרי רישום ה-redirect) ולא בטלפון.
   */
  seedAdmin: () => ({
    phone: optional("SEED_ADMIN_PHONE"),
    email: optional("SEED_ADMIN_EMAIL"),
    name: optional("SEED_ADMIN_NAME"),
    password: optional("SEED_ADMIN_PASSWORD"),
  }),

  /**
   * מפתח Gemini — **לתמלול העברית ולחילוץ הטקסט כאחד**.
   *
   * החליף ב-1.9.2026 את `OPENAI_API_KEY` ו-`ANTHROPIC_API_KEY`: שני
   * הספקים עשו שתי משימות שספק אחד עושה בנקודת קצה אחת, והפיצול קנה שני
   * חשבונות ושתי נקודות כשל בלי לקנות יכולת. ראה `ai/gemini.ts`.
   *
   * בלעדיו שני העיבודים מדולגים ואינם נכשלים.
   */
  geminiApiKey: () => optional("GEMINI_API_KEY"),

  /**
   * זוג המפתחות של "התחברות עם Google" (1.2).
   *
   * **כול-או-כלום כמו `r2()`, ומאותו נימוק:** מפתח אחד מתוך שניים אינו "כמעט
   * מוגדר" אלא כפתור שמפנה לגוגל וחוזר בשגיאה. `undefined` → הכפתור אינו
   * מוצג כלל, וההתחברות בטלפון/מייל ובסיסמה אינה נוגעת בזה.
   *
   * **‏`optional()` ולא `required()` גם בפרודקשן — בשונה מ-R2 וממייל.** שם
   * ההיעדר הוא כשל, כי בלי אחסון אין איפה לשמור קובץ ובלי SMTP אף אחד אינו
   * מקבל הודעה. כאן ההיעדר הוא **ויתור**: המערכת שלמה בלי המסלול הזה, שכן
   * הסיסמה המקומית ממשיכה לעבוד. מה שמונע "ויתור שהוא בעצם שכחה" אינו כשל
   * בעלייה אלא invariant ב-watchdog (`google-login-configured`), שמדווח
   * ל-Sentry בפרודקשן בלי לסכן את ה-healthcheck של הפריסה.
   */
  googleOauth: () => {
    const clientId = optional("GOOGLE_CLIENT_ID");
    const clientSecret = optional("GOOGLE_CLIENT_SECRET");

    if (!clientId || !clientSecret) return undefined;
    return { clientId, clientSecret };
  },

  /**
   * נתיב ל-pg_dump ול-pg_restore. בפרודקשן הם על ה-PATH (מותקנים בקונטיינר),
   * ולכן ברירת המחדל היא השם בלבד. מקומית, ב-Windows, embedded-postgres אינו
   * כולל אותם — מצביעים ל-scoop דרך .env (ראה .env.example).
   */
  pgDumpPath: () => optional("PG_DUMP_PATH") ?? "pg_dump",
  pgRestorePath: () => optional("PG_RESTORE_PATH") ?? "pg_restore",

  /**
   * ה-bucket השני ב-R2 כיעד לגיבוי הלילי — ה-fallback של Gate G6 (חשבון
   * Google One, בלי service account). אותם פרטי חיבור של R2, שם bucket אחר.
   * undefined → הגיבוי נכתב לתיקייה מקומית (פיתוח ובדיקות).
   */
  backupR2: () => {
    const accountId = optional("R2_ACCOUNT_ID");
    const accessKeyId = optional("R2_ACCESS_KEY_ID");
    const secretAccessKey = optional("R2_SECRET_ACCESS_KEY");
    const bucket = optional("R2_BACKUP_BUCKET");

    if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return undefined;
    return { accountId, accessKeyId, secretAccessKey, bucket };
  },

  isProduction: () => isProductionEnv(),
};

/** מחרוזת ריקה נחשבת כלא-מוגדר: כך שורה ריקה ב-.env אינה מתחזה לערך */
function optional(name: string): string | undefined {
  return process.env[name] || undefined;
}
