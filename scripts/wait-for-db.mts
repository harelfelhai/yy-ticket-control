import "dotenv/config";
import { pathToFileURL } from "node:url";
import pg from "pg";

/**
 * ממתין שמסד הנתונים יענה, ורק אז המיגרציות רצות (`npm run db:deploy`, שלב ה-preDeploy
 * של הפריסה ב-Railway).
 *
 * **הבעיה שזה פותר.** בתוכנית ה-Free של Railway גם שירות ה-Postgres נרדם אחרי כמה
 * דקות בלי תעבורה, ומתעורר בחיבור הבא. ב-22.12.2026 הפריסה של מיזוג נכשלה כך: החיבור
 * של `prisma migrate deploy` העיר את המסד, המסד היה מוכן כעבור שנייה וחצי, ו-Prisma
 * כבר נכשל (P1001). כל מיזוג אחרי שקט היה נכשל באותה צורה, והאתר היה ממשיך לרוץ על
 * הגרסה הקודמת בלי שאיש ישים לב.
 *
 * הניסיון הראשון הוא שמעיר את המסד, והבאים ממתינים לו. מסד ער עונה בניסיון הראשון,
 * ולכן ההמתנה אינה עולה דבר בפיתוח. **כתובת המסד אינה מודפסת לעולם**, וגם לא הודעת
 * השגיאה של `pg`, שעלולה לכלול את המארח: רק קוד השגיאה.
 */

/** כמה זמן ממתינים בסך הכול. המסד התעורר תוך שנייה וחצי; קונטיינר קר עשוי להיות איטי בהרבה. */
export const WAIT_TIMEOUT_MS = 120_000;

/** ההפסקה בין ניסיונות */
export const WAIT_INTERVAL_MS = 2_000;

export interface WaitDeps {
  /** ניסיון אחד: מתחבר, מריץ `SELECT 1` וסוגר, או זורק */
  probe: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
}

export interface WaitResult {
  ok: boolean;
  attempts: number;
  /** קוד השגיאה האחרונה, או null כשלא הייתה */
  lastError: string | null;
}

export async function waitForDb(
  deps: WaitDeps,
  options: { timeoutMs: number; intervalMs: number } = { timeoutMs: WAIT_TIMEOUT_MS, intervalMs: WAIT_INTERVAL_MS },
): Promise<WaitResult> {
  const deadline = deps.now() + options.timeoutMs;
  let attempts = 0;
  let lastError: string | null = null;
  for (;;) {
    attempts += 1;
    try {
      await deps.probe();
      return { ok: true, attempts, lastError };
    } catch (error) {
      lastError = errorCode(error);
      if (deps.now() + options.intervalMs > deadline) return { ok: false, attempts, lastError };
      deps.log(`wait-for-db: המסד עוד לא עונה (${lastError}), ניסיון ${attempts}`);
      await deps.sleep(options.intervalMs);
    }
  }
}

/**
 * הקוד בלבד (`ECONNREFUSED`, `57P03`...) ולא ההודעה: ההודעות של `pg` עלולות לכלול את
 * המארח והפורט, והפלט הזה נשמר בלוג הפריסה.
 */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code !== "") return code;
  return error instanceof Error ? error.name : "unknown";
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("wait-for-db: DATABASE_URL אינו מוגדר");
    process.exit(1);
  }

  const result = await waitForDb({
    probe: async () => {
      const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
      // חיבור שנכשל נסגר בידי pg עצמו; `end` רק אחרי חיבור שהצליח
      await client.connect();
      try {
        await client.query("SELECT 1");
      } finally {
        await client.end();
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log: (line) => console.log(line),
  });

  if (!result.ok) {
    console.error(
      `wait-for-db: המסד לא ענה תוך ${WAIT_TIMEOUT_MS / 1000} שניות (${result.attempts} ניסיונות, ${result.lastError})`,
    );
    process.exit(1);
  }
  console.log(`wait-for-db: המסד עונה (ניסיון ${result.attempts})`);
}

/** רץ רק בהפעלה ישירה — הבדיקות מייבאות מכאן את הליבה הטהורה */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(`wait-for-db: ${errorCode(error)}`);
    process.exit(1);
  });
}
