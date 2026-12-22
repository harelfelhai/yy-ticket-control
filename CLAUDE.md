# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## פרודקשן חינמי לפיתוח על Railway Free (מ-1.12.2026)

המערכת פרוסה מחדש ב-https://web-production-337d18de.up.railway.app על תוכנית ה-Free של
Railway (בלי כרטיס, $1 שימוש בחודש), **לצורכי פיתוח בלבד**. פרויקט `yy-ticket-control`
(לשעבר reliable-insight, כי Free אינה מאפשרת פרויקט נוסף), סביבת production, שירותים
`web` ו-`Postgres`. מיזוג ל-`main` פורס, כמו קודם. מה שונה מהפריסה הקודמת:

- **השירותים נרדמים** אחרי כמה דקות בלי תעבורה יוצאת ומתעוררים בבקשה הבאה (עשרות שניות
  לטעינה הראשונה). לשם כך ה-worker מאט כשאין עבודה (ראו AGENTS.md); ג׳וב יומי שהגיע
  זמנו רץ בהתעוררות הבאה. **גם ה-Postgres נרדם**, ולכן `npm run db:deploy` ממתין לו
  לפני המיגרציות (`scripts/wait-for-db.mts`). בלי ההמתנה מיזוג אחרי שקט נכשל בפריסה
  (P1001), והאתר נשאר על הגרסה הקודמת. לבדוק את הפריסה של כל מיזוג: הרשומה ב-
  `gh api repos/<owner>/<repo>/deployments`.
- **`railway.toml` אינו נקרא יותר.** Railway הפסיקה לכבד Config as Code ב-1.12.2026,
  ובפריסה הראשונה המיגרציות לא רצו. ההגדרות (preDeploy `npm run db:deploy`, start,
  healthcheck `/login`, restart on failure) הוחלו על השירות דרך ה-API ויושבות בהגדרות
  השירות ב-Railway. המקור בגיט צריך לעבור ל-`.railway/railway.ts` (`railway config
  migrate`), וזה טרם נעשה — ראו `docs/deployment-status.md`.
- **מדיה** על volume (`/app/.localmedia`, `MEDIA_STORAGE=local`), לא ב-R2. **גיבוי לילי**
  לדיסק הקונטיינר (`BACKUP_STORAGE=local`), נמחק בכל פריסה. **אין Gemini**: תמלול ו-OCR
  מדולגים. קליטת מייל כבויה. WhatsApp מחובר מ-22.12.2026 ל-staging של yy-intake, במצב צל,
  ועוד אינו משתתף בקליטה (`docs/deployment-status.md` § הוואטסאפ). שליחת מייל דרך Gmail API **פעילה** — התראות
  יוצאות באמת, לכתובות שבבסיס.
- **הנתונים חדשים**: הבסיס נזרע בעליית השרת (`SEED_ON_BOOT=1`): מנהל אחד — טוביה,
  `tuvya@yoram-yoel.co.il` (מ-`SEED_ADMIN_EMAIL`/`SEED_ADMIN_NAME`), טלפון `0500000000`,
  סיסמה מ-`SEED_ADMIN_PASSWORD` — ואתר לדוגמה ותחומים. הגיבוי מ-22.11 לא שוחזר — ל-Postgres
  בתוכנית Free אין כתובת ציבורית.
- "התחברות עם Google" תעבוד רק אחרי הוספת
  `https://web-production-337d18de.up.railway.app/api/auth/google/callback` ל-Authorized
  redirect URIs של הלקוח בקונסולת Google.

**הפריסה הקודמת (Hobby, 30.7–22.11.2026) נמחקה.** גיבוי סופי שלה:
`.backups/prod-final-2026-11-22.dump` בתיקיית הפרויקט, במחשב הזה בלבד (מוחרג מ-git);
פורמט custom של `pg_dump` 18, שחזור עם `pg_restore -d <db> --no-owner --no-privileges`.
גיבויים ישנים ומדיה נותרו ב-Cloudflare R2.

@AGENTS.md
