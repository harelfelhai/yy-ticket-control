import { OAuth2Client } from "google-auth-library";
import type { IdTokenVerifier } from "./auth";

/**
 * המאמת האמיתי: הספרייה של Google בודקת את החתימה מול התעודות שהיא מפרסמת, את התוקף,
 * את המנפיק (accounts.google.com) ואת ה-aud. ה-audience מועבר תמיד, כי `auth.ts` מסרב
 * כש-`INTAKE_API_AUDIENCE` חסר.
 *
 * לקוח אחד לתהליך, כדי שהתעודות יישמרו בזיכרון בין בקשות. הקובץ נפרד מ-`auth.ts` כדי
 * שהבדיקות לא יטענו את הספרייה. זהה למאמת של Keramik.
 */

let client: OAuth2Client | null = null;

export const verifyGoogleIdToken: IdTokenVerifier = async (idToken, audience) => {
  client ??= new OAuth2Client();
  const ticket = await client.verifyIdToken({ idToken, audience });
  const payload = ticket.getPayload();
  if (!payload) throw new Error("ID token has no payload");
  return {
    email: typeof payload.email === "string" ? payload.email : null,
    emailVerified: payload.email_verified === true,
    audience: typeof payload.aud === "string" ? payload.aud : null,
  };
};
