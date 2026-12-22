import { env } from "@/lib/env";
import { logWarn } from "@/lib/observability/log";
import { type IdTokenVerifier, type IntakeAuthResult, authorizeIntakeCaller } from "./auth";
import { verifyGoogleIdToken } from "./google-verifier";

/**
 * האימות של כל נתיב ב-`/api/intake/v1`: מחזיר את המתקשר, או תשובת סירוב מוכנה.
 *
 * סירוב נרשם בלוג עם הסיבה בלבד, והטוקן עצמו אינו נרשם לעולם. 404 אינו נרשם: כך נראית
 * כל סביבה שהדגל בה כבוי, וזה אינו אירוע.
 */
export async function guardIntakeRequest(
  request: Request,
  verify: IdTokenVerifier = verifyGoogleIdToken,
): Promise<{ ok: true; caller: string } | { ok: false; response: Response }> {
  const result: IntakeAuthResult = await authorizeIntakeCaller(
    request.headers.get("authorization"),
    env.intakeApi(),
    verify,
  );
  if (result.ok) return result;
  if (result.status !== 404) {
    logWarn("intake_api.refused", { reason: result.reason, path: new URL(request.url).pathname });
  }
  const status = result.status === 404 ? "not_found" : result.status === 500 ? "misconfigured" : "unauthorized";
  return { ok: false, response: Response.json({ status }, { status: result.status }) };
}
