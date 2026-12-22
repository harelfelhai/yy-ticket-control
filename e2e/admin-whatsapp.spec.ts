import { type Page, expect, test } from "@playwright/test";
import { E2E_ADMIN } from "./global-setup";
import { WA_OWNER, seedWhatsapp } from "./whatsapp-fixtures";

/**
 * WA-S12-01 (אפיון מסך 12, §3.7 שדה 5): בכרטיס המשתמש מתג "רשאי לפתוח פניות
 * בוואטסאפ", דלוק כברירת מחדל, ליד מתג המייל — מקצה לקצה, כולל שמירה בשרת
 * ששורדת רענון.
 *
 * **הריצה מחזירה את המתג למצבו.** הבסיס משותף לשני המכשירים ולשאר החבילה,
 * ומתג שנשאר כבוי היה משנה את מצב מנהל ה-seed לכל spec שבא אחריו.
 *
 * בהמשך הקובץ: מסך 17 — מסך המצב של הוואטסאפ (אפיון 1.5).
 */

const LABEL = "רשאי לפתוח פניות בוואטסאפ";

async function loginAsAdmin(page: Page) {
  await page.goto("/board");
  if (new URL(page.url()).pathname === "/login") {
    await page.getByLabel("טלפון או מייל").fill(E2E_ADMIN.phone);
    await page.getByLabel("סיסמה").fill(E2E_ADMIN.password);
    await page.getByRole("button", { name: "כניסה" }).click();
  }
  await expect(page).toHaveURL(/\/board$/);
}

async function openAdminCard(page: Page) {
  await page.goto("/admin/users");
  await page.getByRole("button", { name: E2E_ADMIN.name, exact: true }).click();
  return page.getByRole("dialog");
}

test("WA-S12-01 — מתג הוואטסאפ דלוק כברירת מחדל, וכיבויו נשמר בשרת", async ({ page }) => {
  await loginAsAdmin(page);

  let dialog = await openAdminCard(page);
  const toggle = dialog.getByRole("checkbox", { name: LABEL });
  await expect(toggle).toBeChecked();
  // ליד מתג המייל, באותו גוש
  await expect(dialog.getByRole("checkbox", { name: "רשאי לפתוח פניות במייל" })).toBeVisible();

  // ── כיבוי ההרשאה שורד רענון ──────────────────────────────────────
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  dialog = await openAdminCard(page);
  await expect(dialog.getByRole("checkbox", { name: LABEL })).not.toBeChecked();
  // המייל לא זז
  await expect(dialog.getByRole("checkbox", { name: "רשאי לפתוח פניות במייל" })).toBeChecked();

  // ── ניקוי: הדלקה מחדש ─────────────────────────────────────────────
  await dialog.getByRole("checkbox", { name: LABEL }).click();
  await expect(dialog.getByRole("checkbox", { name: LABEL })).toBeChecked();
  await page.reload();
  dialog = await openAdminCard(page);
  await expect(dialog.getByRole("checkbox", { name: LABEL })).toBeChecked();
});

// ─────────────────────────────── מסך 17 — הוואטסאפ ───────────────────────────────

/**
 * מסך 17 (אפיון 1.5) מקצה לקצה — מסך מצב, **בלי Meta ובלי שירות קליטה**: שרת הבדיקות
 * מוגדר עם המספר של הבדיקות ובלי טוקן (`server-env.ts`), ולכן הוא אינו פונה ל-Meta והמסך
 * אומר שהוואטסאפ לא הוגדר. המצבים נזרעים בבסיס (`seed-whatsapp.ts`), והבדיקה מול Meta
 * נבדקת ב-`tests/integration/wa-number.test.ts`. הנוסחים כלשונם מהאפיון, מסך 17 ומסך 1.
 */
test.describe("מסך 17 — הוואטסאפ", () => {
  test.afterAll(() => seedWhatsapp("clear"));

  test("WA-S17-01 — המספר, המצב, הקליטה, השולחים שלא זוהו, והתקלה במילים", async ({ page }) => {
    seedWhatsapp("connected");
    await loginAsAdmin(page);

    await page.goto("/admin");
    await page.getByRole("link", { name: "וואטסאפ", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/whatsapp$/);
    await expect(page.getByRole("heading", { level: 1, name: "וואטסאפ" })).toBeVisible();

    // שרת הבדיקות בלי טוקן — המסך אומר זאת, ואינו נופל
    await expect(page.getByText("הוואטסאפ עוד לא הוגדר בשרת. יש לפנות למפתח המערכת.")).toBeVisible();
    await expect(page.getByText("+972 50-000-0077")).toBeVisible();
    await expect(page.getByText("פעיל", { exact: true })).toBeVisible();
    await expect(page.getByText("Y&Y אחזקה")).toBeVisible();

    const detail = (label: string) => page.locator("p", { hasText: `${label}:` });
    await expect(detail("ההודעה האחרונה משירות הקליטה")).not.toContainText("עוד לא הגיעה הודעה");
    await expect(detail("השירות קרא לאחרונה את רשימת המשתמשים המורשים")).not.toContainText("עוד לא קרא");
    await expect(detail("מצב הקליטה")).toContainText("כבויה");
    // שתיים ב-30 הימים האחרונים; הישנה מ-40 יום אינה נספרת (WA-21)
    await expect(detail('הודעות עם "תקלה" משולח שלא זוהה, ב-30 הימים האחרונים')).toContainText("2");

    // מסך מצב: אין חיבור, ניתוק, תבניות או הודעת בדיקה (§7 שורה 120)
    for (const name of ["נתק", "חבר מספר", "שלח הודעת בדיקה"]) {
      await expect(page.getByRole("button", { name })).toHaveCount(0);
    }

    seedWhatsapp("error");
    await page.reload();
    await expect(page.getByText("תקלה", { exact: true })).toBeVisible();
    await expect(
      page.getByText("ההרשאה של המערכת לשלוח מהמספר בוטלה או פגה — יש לפנות למפתח המערכת."),
    ).toBeVisible();

    // המספר הוגדר והמערכת עוד לא ראתה אותו: המזהה, בלי מצב, ובלי הודעות
    seedWhatsapp("clear");
    await page.reload();
    await expect(page.getByText("300000000000077")).toBeVisible();
    await expect(page.getByText("פעיל", { exact: true })).toHaveCount(0);
    await expect(detail("ההודעה האחרונה משירות הקליטה")).toContainText("עוד לא הגיעה הודעה");
    await expect(detail("השירות קרא לאחרונה את רשימת המשתמשים המורשים")).toContainText("עוד לא קרא");
  });

  test("WA-S1-02 — באנר בראש הלוח: למנהל המערכת, רק כשהוואטסאפ בתקלה, והקישור מוביל למסך 17", async ({
    page,
    browser,
  }) => {
    const BANNER = "הוואטסאפ בתקלה — המערכת אינה יכולה לענות מהמספר.";
    seedWhatsapp("error");
    await loginAsAdmin(page);
    await page.goto("/board");
    const banner = page.getByRole("status").filter({ hasText: BANNER });
    await expect(banner).toBeVisible();
    const link = banner.getByRole("link", { name: "לפרטים" });
    await expect(link).toHaveAttribute("href", "/admin/whatsapp");
    await link.click();
    await expect(page).toHaveURL(/\/admin\/whatsapp$/);
    await expect(page.getByText("תקלה", { exact: true })).toBeVisible();

    // בעלים — אין באנר, גם בתקלה
    const context = await browser.newContext();
    const owner = await context.newPage();
    await owner.goto("/login");
    await owner.getByLabel("טלפון או מייל").fill(WA_OWNER.phone);
    await owner.getByLabel("סיסמה").fill(WA_OWNER.password);
    await owner.getByRole("button", { name: "כניסה" }).click();
    await expect(owner).toHaveURL(/\/board$/);
    await expect(owner.getByText(BANNER)).toHaveCount(0);
    await context.close();

    // "פעיל" — אין באנר: חיווי קבוע מלמד להפסיק לקרוא אותו
    seedWhatsapp("connected");
    await page.goto("/board");
    // הלוח מרונדר בשרת: אחרי goto התוכן כבר שם, והיעדר הבאנר הוא תשובה ולא מרוץ
    await expect(page.getByText(BANNER)).toHaveCount(0);
  });

  test("אין סקריפט חיצוני: ה-CSP של מסך 17 כמו בשאר המערכת", async ({ page }) => {
    await loginAsAdmin(page);
    const screen = await page.goto("/admin/whatsapp");
    const hub = await page.goto("/admin");
    expect(screen?.headers()["content-security-policy"]).not.toContain("facebook");
    expect(screen?.headers()["content-security-policy"]).toBe(hub?.headers()["content-security-policy"]);
  });

  test("WA-S17-01 — מנהל מערכת בלבד: בעלים מוחזר ללוח, ואין לו כרטיס ברכזת", async ({ browser }) => {
    seedWhatsapp("connected");
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("טלפון או מייל").fill(WA_OWNER.phone);
    await page.getByLabel("סיסמה").fill(WA_OWNER.password);
    await page.getByRole("button", { name: "כניסה" }).click();
    await expect(page).toHaveURL(/\/board$/);

    await page.goto("/admin/whatsapp");
    await expect(page).toHaveURL(/\/board$/);
    await page.goto("/admin");
    await expect(page.getByRole("link", { name: "וואטסאפ", exact: true })).toHaveCount(0);
    await context.close();
  });
});
