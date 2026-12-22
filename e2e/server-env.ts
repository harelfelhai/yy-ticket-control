import { WA_PHONE_NUMBER_ID } from "./whatsapp-fixtures";

/**
 * משתני ערוצי הקליטה — מייל ווואטסאפ — **מאופסים בכל שרת שבדיקות מרימות.**
 *
 * שרת הבדיקות הוא `next dev`/`next start` רגיל, ו-Next טוען בעצמו את
 * `.env.local` של המכונה. בלי האיפוס, מכונה שהוגדר בה חשבון Gmail הייתה
 * מריצה את חבילת הבדיקות **מול התיבה האמיתית**: התראות לקבלני דמה היו
 * יוצאות כמיילים אמיתיים, ומ-1.3 עובד הקליטה שבתוך השרת היה קורא את התיבה
 * המשותפת ופותח טיוטות בבסיס הבדיקות — כלומר גם עונה לשולחים אמיתיים.
 *
 * מחרוזת ריקה ולא השמטה: Next אינו דורס משתנה שכבר קיים ב-`process.env`,
 * ו-`env.ts` מתייחס לריק כלא-מוגדר. זו אותה טכניקה של `GEMINI_API_KEY`
 * ו-`NEXT_PUBLIC_SENTRY_DSN` בקונפיגים.
 *
 * מ-1.4 אותו דבר לוואטסאפ, ומ-1.5 גם לשירות הקליטה: בלי `INTAKE_API_ENABLED` נתיבי
 * השירות מחזירים 404, בלי הדגל שום הודעה אינה נקלטת, ובלי `WHATSAPP_ACCESS_TOKEN`
 * השרת אינו יכול לפנות ל-Meta — כך שרת בדיקות לעולם אינו קולט מהמספר העסקי ואינו
 * עונה ממנו.
 *
 * **המספר עצמו מוגדר, ולא מאופס** (`WA_PHONE_NUMBER_ID`, מזהה שאינו של אף מספר
 * אמיתי): מסך 17 והבאנר בלוח קוראים את המספר שבסביבה, וה-E2E זורע לו שורה במצבים
 * שונים. בלי טוקן, המספר אינו מוביל לשום פנייה החוצה.
 *
 * בדיקה שצריכה ערוץ מקבלת אותו כפיל מוזרק, לא דרך הסביבה.
 * `tests/conformance/source/email-intake.test.ts` מוודא שכל קונפיג של
 * Playwright פורש את האובייקט הזה.
 */
export const MAIL_ISOLATION_ENV = {
  GMAIL_USER: "",
  GMAIL_APP_PASSWORD: "",
  GMAIL_REFRESH_TOKEN: "",
  NOTIFY_FROM_EMAIL: "",
  EMAIL_INTAKE_ENABLED: "",
  EMAIL_INTAKE_NONPROD: "",
  EMAIL_INTAKE_PILOT_ADDRESSES: "",
  INTAKE_API_ENABLED: "",
  INTAKE_API_AUDIENCE: "",
  INTAKE_API_CALLERS: "",
  WHATSAPP_PHONE_NUMBER_ID: WA_PHONE_NUMBER_ID,
  WHATSAPP_ACCESS_TOKEN: "",
  WHATSAPP_GRAPH_VERSION: "",
  WHATSAPP_INTAKE_ENABLED: "",
  WHATSAPP_INTAKE_NONPROD: "",
  WHATSAPP_INTAKE_PILOT_PHONES: "",
  WHATSAPP_INTAKE_MODE: "",
  WHATSAPP_GRAPH_HOST: "",
} as const;
