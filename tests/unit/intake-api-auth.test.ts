import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { type IdTokenVerifier, type VerifiedIdToken, authorizeIntakeCaller } from "@/lib/intake-api/auth";

/**
 * מי רשאי לקרוא ל-`/api/intake/v1` (`docs/intake-relay.md`, "אימות"). כל שורה בטבלת
 * התשובות של החוזה היא מקרה כאן, והמאמת של Google מוזרק: הבדיקה אינה פונה לרשת.
 */

const AUDIENCE = "https://tickets.example.test";
const CALLER = "yy-intake-staging@project.iam.gserviceaccount.com";
const config = { audience: AUDIENCE, callers: [CALLER] };

function verifierReturning(token: Partial<VerifiedIdToken>): IdTokenVerifier & { calls: string[] } {
  const calls: string[] = [];
  const verify = async (idToken: string, audience: string) => {
    calls.push(`${idToken}@${audience}`);
    return { email: CALLER, emailVerified: true, audience: AUDIENCE, ...token };
  };
  return Object.assign(verify, { calls });
}

const failing: IdTokenVerifier = async () => {
  throw new Error("Wrong recipient, payload audience != requiredAudience");
};

describe("authorizeIntakeCaller — טבלת התשובות של החוזה", () => {
  it("404 כשהדגל כבוי, בלי להסתכל בטוקן", async () => {
    const verify = verifierReturning({});
    expect(await authorizeIntakeCaller("Bearer t", undefined, verify)).toEqual({
      ok: false,
      status: 404,
      reason: "disabled",
    });
    expect(verify.calls).toEqual([]);
  });

  it("500 כש-INTAKE_API_AUDIENCE חסר — הגדרה שגויה אינה אישור", async () => {
    const result = await authorizeIntakeCaller("Bearer t", { ...config, audience: null }, verifierReturning({}));
    expect(result).toMatchObject({ ok: false, status: 500, reason: "misconfigured" });
  });

  it.each([null, "", "Basic abc", "Bearer", "Bearer a b"])("401 בלי טוקן Bearer תקין (%s)", async (header) => {
    expect(await authorizeIntakeCaller(header, config, verifierReturning({}))).toMatchObject({
      status: 401,
      reason: "no_token",
    });
  });

  it("401 כשהספרייה של Google דוחה את הטוקן", async () => {
    expect(await authorizeIntakeCaller("Bearer t", config, failing)).toMatchObject({
      status: 401,
      reason: "invalid_token",
    });
  });

  it("בודק שוב את ה-audience גם כשהמאמת העביר אותו", async () => {
    const result = await authorizeIntakeCaller(
      "Bearer t",
      config,
      verifierReturning({ audience: "https://other.example.test" }),
    );
    expect(result).toMatchObject({ status: 401, reason: "invalid_token" });
  });

  it("401 כשאין מייל, או שהמייל אינו מאומת", async () => {
    expect(await authorizeIntakeCaller("Bearer t", config, verifierReturning({ email: null }))).toMatchObject({
      reason: "unverified_email",
    });
    expect(await authorizeIntakeCaller("Bearer t", config, verifierReturning({ emailVerified: false }))).toMatchObject(
      { reason: "unverified_email" },
    );
  });

  it("401 לזהות תקינה של Google שאינה ברשימה", async () => {
    const result = await authorizeIntakeCaller("Bearer t", config, verifierReturning({ email: "someone@gmail.com" }));
    expect(result).toMatchObject({ status: 401, reason: "unknown_caller" });
  });

  it("מקבל מתקשר מהרשימה בלי תלות באותיות גדולות, ומבקש מהמאמת את ה-audience שלנו", async () => {
    const verify = verifierReturning({ email: CALLER.toUpperCase() });
    expect(await authorizeIntakeCaller("bearer tok123", config, verify)).toEqual({ ok: true, caller: CALLER });
    expect(verify.calls).toEqual([`tok123@${AUDIENCE}`]);
  });
});

describe("env.intakeApi — הדגל וההגדרה", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("כבוי בלי INTAKE_API_ENABLED=1, גם כשהשאר מוגדר", () => {
    vi.stubEnv("INTAKE_API_ENABLED", "true");
    vi.stubEnv("INTAKE_API_AUDIENCE", AUDIENCE);
    vi.stubEnv("INTAKE_API_CALLERS", CALLER);
    expect(env.intakeApi()).toBeUndefined();
  });

  it("מסיר לוכסן בסוף ה-audience, ומנרמל את רשימת המתקשרים", () => {
    vi.stubEnv("INTAKE_API_ENABLED", "1");
    vi.stubEnv("INTAKE_API_AUDIENCE", ` ${AUDIENCE}/ `);
    vi.stubEnv("INTAKE_API_CALLERS", ` ${CALLER.toUpperCase()} , ,not-an-email, ${CALLER}`);
    expect(env.intakeApi()).toEqual({ audience: AUDIENCE, callers: [CALLER] });
  });

  it("audience חסר נשאר null, כדי שכל בקשה תיענה ב-500", () => {
    vi.stubEnv("INTAKE_API_ENABLED", "1");
    vi.stubEnv("INTAKE_API_AUDIENCE", "");
    vi.stubEnv("INTAKE_API_CALLERS", CALLER);
    expect(env.intakeApi()).toEqual({ audience: null, callers: [CALLER] });
  });
});
