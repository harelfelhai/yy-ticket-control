import { describe, expect, it } from "vitest";
import { decodeIssue, encodeIssue } from "@/lib/whatsapp/connection-issue";

/**
 * הקוד של "תקלה" במסך 17 נשמר כמחרוזת ב-`WaNumber.lastError`, והמסך מתרגם אותו לנוסח
 * של האפיון. מה שנבדק: הלוך-חזור לכל קוד, ושערך שאינו מוכר — גם קוד שנשאר מ-1.4 — מוצג
 * כ"הבדיקה נכשלה" עם הערך עצמו, ולא נבלע.
 */
describe("connection-issue — הקוד של \"תקלה\"", () => {
  it.each([
    [{ code: "token_revoked" } as const, "token_revoked"],
    [{ code: "number_missing" } as const, "number_missing"],
    [{ code: "check_failed", error: "Graph 400 (100)" } as const, "check_failed:Graph 400 (100)"],
  ])("%j ↔ %s", (issue, stored) => {
    expect(encodeIssue(issue)).toBe(stored);
    expect(decodeIssue(stored)).toEqual(issue);
  });

  it("קוד שאינו מוכר, כמו הקודים של 1.4 — \"הבדיקה נכשלה\" עם הערך שנשמר", () => {
    expect(decodeIssue("partner_removed:PRIMARY_INACTIVITY")).toEqual({
      code: "check_failed",
      error: "partner_removed:PRIMARY_INACTIVITY",
    });
  });

  it("בלי ערך — אין קוד (המסך מציג אז \"הבדיקה נכשלה\" בלי פירוט)", () => {
    expect(decodeIssue(null)).toBeNull();
    expect(decodeIssue("")).toBeNull();
  });
});
