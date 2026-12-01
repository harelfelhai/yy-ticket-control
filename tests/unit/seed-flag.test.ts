import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";

/**
 * `SEED_ON_BOOT` — הדגל שמריץ את ה-seed בעליית השרת. כמו שאר דגלי הוויתור
 * המפורש, רק `"1"` מדליק אותו.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("seedOnBoot", () => {
  it("כבוי כשאין משתנה", () => {
    vi.stubEnv("SEED_ON_BOOT", undefined);
    expect(env.seedOnBoot()).toBe(false);
  });

  it("דלוק רק עם הערך 1 בדיוק", () => {
    vi.stubEnv("SEED_ON_BOOT", "1");
    expect(env.seedOnBoot()).toBe(true);
  });

  it.each(["true", "yes", "0", " 1"])("%j אינו מדליק", (value) => {
    vi.stubEnv("SEED_ON_BOOT", value);
    expect(env.seedOnBoot()).toBe(false);
  });
});
