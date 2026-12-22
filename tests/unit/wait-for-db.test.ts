import { describe, expect, it } from "vitest";
import { type WaitDeps, errorCode, waitForDb } from "../../scripts/wait-for-db.mjs";

/**
 * ההמתנה למסד לפני המיגרציות (`npm run db:deploy`). בלעדיה כל פריסה אחרי שקט נכשלה
 * ב-Railway Free, כי החיבור של המיגרציה הוא שמעיר את המסד הרדום (22.12.2026). הלולאה
 * נבדקת בזמן מדומה: בלי מסד ובלי המתנה אמיתית.
 */

function fakeDeps(failures: unknown[]): WaitDeps & { logs: string[]; slept: number[]; probes: () => number } {
  let clock = 0;
  let probes = 0;
  const logs: string[] = [];
  const slept: number[] = [];
  return {
    probe: async () => {
      probes += 1;
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
    },
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    now: () => clock,
    log: (line) => logs.push(line),
    logs,
    slept,
    probes: () => probes,
  };
}

const refused = Object.assign(new Error("connect ECONNREFUSED 10.1.2.3:5432"), { code: "ECONNREFUSED" });
const starting = Object.assign(new Error("the database system is starting up"), { code: "57P03" });
const options = { timeoutMs: 10_000, intervalMs: 2_000 };

describe("waitForDb", () => {
  it("מסד ער עונה בניסיון הראשון, בלי המתנה ובלי פלט", async () => {
    const deps = fakeDeps([]);
    expect(await waitForDb(deps, options)).toEqual({ ok: true, attempts: 1, lastError: null });
    expect(deps.slept).toEqual([]);
    expect(deps.logs).toEqual([]);
  });

  it("מסד רדום: הניסיון הראשון מעיר אותו, והשלישי מצליח (מה שקרה ב-22.12)", async () => {
    const deps = fakeDeps([refused, starting]);
    expect(await waitForDb(deps, options)).toEqual({ ok: true, attempts: 3, lastError: "57P03" });
    expect(deps.slept).toEqual([2_000, 2_000]);
  });

  it("מוותר כשהזמן נגמר, ומחזיר את הקוד האחרון — לא ממתין מעבר לתקרה", async () => {
    const deps = fakeDeps(Array.from({ length: 50 }, () => refused));
    const result = await waitForDb(deps, options);
    expect(result).toEqual({ ok: false, attempts: 6, lastError: "ECONNREFUSED" });
    expect(deps.slept.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(options.timeoutMs);
  });

  it("הפלט אינו נושא את המארח או את הכתובת — רק את קוד השגיאה", async () => {
    const deps = fakeDeps([refused]);
    await waitForDb(deps, options);
    expect(deps.logs).toHaveLength(1);
    expect(deps.logs[0]).toContain("ECONNREFUSED");
    expect(deps.logs.join("\n")).not.toMatch(/10\.1\.2\.3|5432/);
  });
});

describe("errorCode", () => {
  it("מעדיף את הקוד, ובלעדיו את שם השגיאה ולא את ההודעה", () => {
    expect(errorCode(refused)).toBe("ECONNREFUSED");
    expect(errorCode(new TypeError("postgres://user:secret@host/db"))).toBe("TypeError");
    expect(errorCode("boom")).toBe("unknown");
    expect(errorCode(null)).toBe("unknown");
  });
});
