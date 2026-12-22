import { type JWTVerifyGetKey, createRemoteJWKSet, jwtVerify } from "jose";
import type { IdTokenVerifier } from "./auth";

/**
 * המאמת האמיתי: חתימה מול המפתחות ש-Google מפרסמת, תוקף, מנפיק ו-audience — ב-`jose`,
 * הספרייה ש-`openid-client` (ההתחברות עם Google, 1.2) כבר נשען עליה. ה-audience מועבר
 * תמיד, כי `auth.ts` מסרב כש-`INTAKE_API_AUDIENCE` חסר.
 *
 * **לא `google-auth-library`**, אף שהיא עושה את אותה בדיקה (ו-Keramik משתמש בה): SC-OUT-02
 * אוסר אותה, כי היא הדרך הקצרה ל-API אחרים של Google, והגבול של המערכת הוא "Google לזהות
 * בלבד" (אפיון §6). מאותו טעם כתובת המפתחות אינה כתובה כאן: היא נקראת ממסמך ה-discovery
 * של המנפיק, כמו שההתחברות עושה.
 *
 * מאמת אחד לתהליך, כדי שהמפתחות יישמרו בזיכרון בין בקשות; `jose` מרענן אותם כשמגיע טוקן
 * שחתום במפתח שאינו מוכר (Google מחליפה מפתחות). הקובץ נפרד מ-`auth.ts` כדי שהבדיקות של
 * ההרשאה לא יטענו רשת.
 */

const ISSUER = "https://accounts.google.com";
/** Google מנפיקה את שתי הצורות של ה-`iss` */
const ISSUERS = [ISSUER, "accounts.google.com"];
const DISCOVERY_TIMEOUT_MS = 10_000;

let keys: Promise<JWTVerifyGetKey> | null = null;

async function loadKeys(): Promise<JWTVerifyGetKey> {
  const response = await fetch(`${ISSUER}/.well-known/openid-configuration`, {
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`ה-discovery של Google החזיר ${response.status}`);
  }
  const { jwks_uri: jwksUri } = (await response.json()) as { jwks_uri?: unknown };
  if (typeof jwksUri !== "string" || !jwksUri.startsWith("https://")) {
    throw new Error("ה-discovery של Google בלי כתובת מפתחות ב-https");
  }
  return createRemoteJWKSet(new URL(jwksUri));
}

export const verifyGoogleIdToken: IdTokenVerifier = async (idToken, audience) => {
  keys ??= loadKeys().catch((error: unknown) => {
    // כשל ב-discovery אינו נשמר: הבקשה הבאה מנסה שוב
    keys = null;
    throw error;
  });
  const { payload } = await jwtVerify(idToken, await keys, {
    issuer: ISSUERS,
    audience,
    algorithms: ["RS256"],
    clockTolerance: 60,
  });
  return {
    email: typeof payload.email === "string" ? payload.email : null,
    emailVerified: payload.email_verified === true,
    audience: typeof payload.aud === "string" ? payload.aud : null,
  };
};
