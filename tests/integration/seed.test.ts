import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { SEED_ADMIN_PHONE, seedInitialData } from "@/lib/seed";
import { resetDb } from "../helpers/reset-db";

/**
 * ה-seed רץ גם על סביבה חיה (בעליית השרת, `SEED_ON_BOOT=1`), ולכן שתי
 * התכונות שנבדקות כאן הן בדיוק מה שמונע תאונה שם: הוא אינו משכפל, ואינו
 * דורס סיסמה של מנהל קיים.
 */

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("seedInitialData", () => {
  it("יוצר מנהל, תחומים ואתר לדוגמה — ובריצה שנייה אינו משכפל ואינו דורס", async () => {
    vi.stubEnv("SEED_ADMIN_PASSWORD", "seed-pass-123456");
    const lines: string[] = [];

    const first = await seedInitialData((line) => lines.push(line));

    expect(first.adminCreated).toBe(true);
    expect(await db.domain.count()).toBe(10);
    expect(await db.site.count()).toBe(1);
    expect(await db.building.count()).toBe(2);
    expect(await db.apartment.count()).toBe(6);
    const admin = await db.user.findUnique({ where: { phone: SEED_ADMIN_PHONE } });
    expect(admin?.role).toBe("ADMIN");
    expect(await verifyPassword(admin!.passwordHash, "seed-pass-123456")).toBe(true);
    expect(lines.join("\n")).toContain("seed-pass-123456");

    vi.stubEnv("SEED_ADMIN_PASSWORD", "other-pass-654321");
    const second = await seedInitialData(() => {});

    expect(second.adminCreated).toBe(false);
    expect(await db.domain.count()).toBe(10);
    expect(await db.apartment.count()).toBe(6);
    expect(await db.user.count()).toBe(1);
    const same = await db.user.findUnique({ where: { phone: SEED_ADMIN_PHONE } });
    expect(same?.passwordHash).toBe(admin?.passwordHash);
  });

  it("בלי SEED_ADMIN_PASSWORD — סיסמה אקראית שמודפסת פעם אחת ועובדת", async () => {
    vi.stubEnv("SEED_ADMIN_PASSWORD", undefined);
    const lines: string[] = [];

    await seedInitialData((line) => lines.push(line));

    const printed = lines.find((line) => line.includes("סיסמה:"));
    expect(printed).toBeDefined();
    const password = printed!.split("סיסמה:")[1].trim();
    expect(password.length).toBeGreaterThanOrEqual(12);
    const admin = await db.user.findUnique({ where: { phone: SEED_ADMIN_PHONE } });
    expect(await verifyPassword(admin!.passwordHash, password)).toBe(true);
  });
});
