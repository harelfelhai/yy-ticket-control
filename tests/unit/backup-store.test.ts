import { afterEach, describe, expect, it, vi } from "vitest";
import { selectBackupStore } from "@/lib/backup/store";

/**
 * בחירת יעד הגיבוי לפי הסביבה.
 *
 * הכלל: בפרודקשן בלי R2 הגיבוי נכשל בקול. החריג היחיד הוא ויתור מפורש
 * (`BACKUP_STORAGE=local`), שנוסף ב-1.12.2026 לפריסת הפיתוח החינמית —
 * ולכן נבדק כאן שהוא עובד רק כשנאמר במפורש, ושכשל השקט לא חזר בדלת האחורית.
 */

function setEnv(values: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

const NO_R2 = {
  R2_ACCOUNT_ID: undefined,
  R2_ACCESS_KEY_ID: undefined,
  R2_SECRET_ACCESS_KEY: undefined,
  R2_BACKUP_BUCKET: undefined,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("selectBackupStore", () => {
  it("בפרודקשן בלי R2 ובלי ויתור — כשל רועש שמזכיר את הוויתור", () => {
    setEnv({ ...NO_R2, BACKUP_STORAGE: undefined, NODE_ENV: "production" });
    expect(() => selectBackupStore()).toThrow(/BACKUP_STORAGE=local/);
  });

  it("בפרודקשן עם BACKUP_STORAGE=local — הדיסק המקומי, במפורש", () => {
    setEnv({ ...NO_R2, BACKUP_STORAGE: "local", NODE_ENV: "production" });
    expect(selectBackupStore().name).toBe("local");
  });

  it("ערך שאינו בדיוק `local` אינו ויתור — כמו MEDIA_STORAGE", () => {
    setEnv({ ...NO_R2, BACKUP_STORAGE: "true", NODE_ENV: "production" });
    expect(() => selectBackupStore()).toThrow();
  });

  it("מחוץ לפרודקשן — הדיסק המקומי גם בלי ויתור", () => {
    setEnv({ ...NO_R2, BACKUP_STORAGE: undefined, NODE_ENV: "test" });
    expect(selectBackupStore().name).toBe("local");
  });

  it("R2 מלא גובר על הוויתור — הוויתור הוא fallback, לא העדפה", () => {
    setEnv({
      R2_ACCOUNT_ID: "acc",
      R2_ACCESS_KEY_ID: "key",
      R2_SECRET_ACCESS_KEY: "secret",
      R2_BACKUP_BUCKET: "bucket",
      BACKUP_STORAGE: "local",
      NODE_ENV: "production",
    });
    expect(selectBackupStore().name).not.toBe("local");
  });
});
