// @vitest-environment node
// `jose` נשען על WebCrypto של Node; ב-jsdom אין `crypto.subtle` מלא.
import { type JWK, SignJWT, exportJWK, generateKeyPair } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * המאמת האמיתי של טוקן הזהות של שירות הקליטה (`intake-api/google-verifier.ts`) — **בלי
 * רשת**: מפתח RSA שנוצר כאן חותם את הטוקנים, ו-`fetch` מזויף מגיש את מסמך ה-discovery
 * של `accounts.google.com` ואת המפתח הציבורי. מה שנבדק הוא מה ש-`auth.ts` סומך עליו:
 * טוקן תקין מחזיר את המייל, וכל טוקן אחר נזרק — חתימה זרה, מנפיק אחר, audience אחר,
 * תוקף שעבר, וחתימה בלי אלגוריתם.
 */

const AUDIENCE = "https://tickets.example.test";
const DISCOVERY = "https://accounts.google.com/.well-known/openid-configuration";
const JWKS_URI = "https://keys.example.test/oauth2/v3/certs";
const CALLER = "yy-intake@project.iam.gserviceaccount.com";

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwk: JWK;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  otherKey = (await generateKeyPair("RS256")).privateKey;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Google מזויפת: ה-discovery והמפתחות. מחזירה את רשימת הכתובות שנקראו. */
function fakeGoogle(options: { discoveryStatus?: number; jwksUri?: string } = {}): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url === DISCOVERY) {
        if (options.discoveryStatus) return new Response("", { status: options.discoveryStatus });
        return Response.json({ issuer: "https://accounts.google.com", jwks_uri: options.jwksUri ?? JWKS_URI });
      }
      if (url === JWKS_URI) return Response.json({ keys: [jwk] });
      return new Response("not found", { status: 404 });
    }),
  );
  return calls;
}

function token(
  options: { issuer?: string; audience?: string; expiresAt?: number; key?: CryptoKey; claims?: Record<string, unknown> } = {},
): Promise<string> {
  return new SignJWT({ email: CALLER, email_verified: true, ...options.claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(options.issuer ?? "https://accounts.google.com")
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(options.expiresAt ?? "5m")
    .sign(options.key ?? privateKey);
}

/** מודול טרי לכל בדיקה: המפתחות נשמרים בזיכרון התהליך */
async function verifier() {
  vi.resetModules();
  return (await import("@/lib/intake-api/google-verifier")).verifyGoogleIdToken;
}

describe("verifyGoogleIdToken", () => {
  it("טוקן תקין: המייל, האימות שלו וה-audience — והמפתחות נקראים מה-discovery של המנפיק", async () => {
    const calls = fakeGoogle();
    const verify = await verifier();
    await expect(verify(await token(), AUDIENCE)).resolves.toEqual({
      email: CALLER,
      emailVerified: true,
      audience: AUDIENCE,
    });
    expect(calls).toEqual([DISCOVERY, JWKS_URI]);
  });

  it("המפתחות נשמרים בין בקשות: בקשה שנייה אינה פונה ל-Google", async () => {
    const calls = fakeGoogle();
    const verify = await verifier();
    await verify(await token(), AUDIENCE);
    await verify(await token(), AUDIENCE);
    expect(calls).toEqual([DISCOVERY, JWKS_URI]);
  });

  it("גם המנפיק בצורה בלי https, כפי ש-Google מנפיקה לפעמים", async () => {
    fakeGoogle();
    const verify = await verifier();
    await expect(verify(await token({ issuer: "accounts.google.com" }), AUDIENCE)).resolves.toMatchObject({ email: CALLER });
  });

  it("מייל שלא אומת חוזר כמו שהוא — ההכרעה ב-auth.ts", async () => {
    fakeGoogle();
    const verify = await verifier();
    await expect(verify(await token({ claims: { email_verified: false } }), AUDIENCE)).resolves.toMatchObject({
      emailVerified: false,
    });
  });

  it.each([
    ["חתימה במפתח אחר", () => token({ key: otherKey })],
    ["מנפיק אחר", () => token({ issuer: "https://evil.example.test" })],
    ["audience של מערכת אחרת", () => token({ audience: "https://keramik.example.test" })],
    ["תוקף שעבר לפני יותר מדקה", () => token({ expiresAt: Math.floor(Date.now() / 1000) - 120 })],
  ])("%s — נזרק", async (_name, make) => {
    fakeGoogle();
    const verify = await verifier();
    await expect(verify(await make(), AUDIENCE)).rejects.toThrow();
  });

  it("טוקן בלי חתימה (alg none) — נזרק", async () => {
    fakeGoogle();
    const verify = await verifier();
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${encode({ alg: "none" })}.${encode({
      iss: "https://accounts.google.com",
      aud: AUDIENCE,
      email: CALLER,
      email_verified: true,
      iat: now,
      exp: now + 300,
    })}.`;
    await expect(verify(unsigned, AUDIENCE)).rejects.toThrow();
  });

  it("discovery שנכשל — נזרק, ואינו נשמר: הבקשה הבאה מנסה שוב", async () => {
    fakeGoogle({ discoveryStatus: 503 });
    const verify = await verifier();
    await expect(verify(await token(), AUDIENCE)).rejects.toThrow("503");

    const calls = fakeGoogle();
    await expect(verify(await token(), AUDIENCE)).resolves.toMatchObject({ email: CALLER });
    expect(calls).toEqual([DISCOVERY, JWKS_URI]);
  });

  it("כתובת מפתחות שאינה https — נזרק, בלי לפנות אליה", async () => {
    const calls = fakeGoogle({ jwksUri: "http://keys.example.test/certs" });
    const verify = await verifier();
    await expect(verify(await token(), AUDIENCE)).rejects.toThrow("https");
    expect(calls).toEqual([DISCOVERY]);
  });
});
