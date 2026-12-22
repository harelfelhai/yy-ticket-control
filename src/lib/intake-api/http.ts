import type { z } from "zod";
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

/**
 * הגוף של בקשה משירות הקליטה, אחרי הסכמה, או תשובת 400 מוכנה. 400 אומר לשירות
 * "אל תנסה שוב" (החוזה), ולכן הוא נשמר לגוף שלא יתקבל גם בפעם הבאה: JSON שבור,
 * או מעטפת שאינה לפי החוזה.
 */
export async function readIntakeBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return invalidBody(["גוף שאינו JSON"]);
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  return invalidBody(parsed.error.issues.map((issue) => `${issue.path.join(".") || "(גוף)"}: ${issue.message}`));
}

/** 400 עם הסיבות, ושורת לוג שמאפשרת למצוא את הצד שבנה את הבקשה */
export function invalidBody(issues: string[]): { ok: false; response: Response } {
  logWarn("intake_api.invalid_body", { issues: issues.slice(0, 5).join(" | ").slice(0, 500), count: issues.length });
  return { ok: false, response: Response.json({ status: "invalid", issues }, { status: 400 }) };
}
