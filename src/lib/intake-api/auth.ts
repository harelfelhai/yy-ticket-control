import type { IntakeApiConfig } from "@/lib/env";

/**
 * מי רשאי לקרוא ל-`/api/intake/v1/*` (`docs/intake-relay.md`, "אימות"): שירות הקליטה של
 * העסק, בזהות של ה-service account שלו.
 *
 * **בלי סוד משותף.** השירות מציג טוקן זהות שחתום בידי Google (`Authorization: Bearer`),
 * ואנחנו מאמתים חתימה, תוקף, מנפיק ו-audience, ודורשים מייל מאומת שנמצא ברשימת המורשים.
 * אותה צורה כמו ב-Keramik (`src/lib/intake-api/auth.ts` שם), שמול אותו שירות: פונקציה
 * טהורה עם מאמת מוזרק, כך שכל סירוב נבדק בלי HTTP ובלי Google.
 */

export interface VerifiedIdToken {
  email: string | null;
  emailVerified: boolean;
  /** ה-aud של הטוקן, ונבדק שוב כאן, כדי שמאמת שדילג עליו לא יעביר */
  audience: string | null;
}

/** מאמת טוקן זהות של Google עבור audience, וזורק כשהוא אינו תקין */
export type IdTokenVerifier = (idToken: string, audience: string) => Promise<VerifiedIdToken>;

export type IntakeAuthResult =
  | { ok: true; caller: string }
  | {
      ok: false;
      status: 404 | 401 | 500;
      reason: "disabled" | "misconfigured" | "no_token" | "invalid_token" | "unverified_email" | "unknown_caller";
    };

export async function authorizeIntakeCaller(
  authorization: string | null,
  config: IntakeApiConfig | undefined,
  verify: IdTokenVerifier,
): Promise<IntakeAuthResult> {
  if (!config) return { ok: false, status: 404, reason: "disabled" };
  if (!config.audience) return { ok: false, status: 500, reason: "misconfigured" };

  const match = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "");
  const idToken = match?.[1];
  if (!idToken) return { ok: false, status: 401, reason: "no_token" };

  let token: VerifiedIdToken;
  try {
    token = await verify(idToken, config.audience);
  } catch {
    return { ok: false, status: 401, reason: "invalid_token" };
  }
  if (token.audience !== config.audience) return { ok: false, status: 401, reason: "invalid_token" };
  if (!token.email || !token.emailVerified) return { ok: false, status: 401, reason: "unverified_email" };

  const caller = token.email.trim().toLowerCase();
  if (!config.callers.includes(caller)) return { ok: false, status: 401, reason: "unknown_caller" };
  return { ok: true, caller };
}
