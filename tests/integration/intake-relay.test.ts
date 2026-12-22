import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getClaims } from "@/app/api/intake/v1/claims/route";
import { POST as postMessages } from "@/app/api/intake/v1/whatsapp/messages/route";
import { POST as postStatuses } from "@/app/api/intake/v1/whatsapp/statuses/route";
import { JOB_TYPES } from "@/jobs/types";
import { db } from "@/lib/db";
import { handleWaIntake } from "@/lib/services/wa-intake";
import { recordWebhookEvent } from "@/lib/services/wa-webhook";
import { HEARTBEAT, getHeartbeat } from "@/watchdog/heartbeat";
import { resetDb } from "../helpers/reset-db";
import { FULL_REPORT, JPEG, WORLD_PHONE_NUMBER_ID, type WaWorld, liveDeps, makeWaUser, seedWaWorld, voice } from "../helpers/wa-live";

/**
 * **הנתיבים של שירות הקליטה** (`docs/intake-relay.md`, אפיון 1.5 §2.7): claims, השאלה על
 * צרור ומצב המסירה — דרך ה-route handlers עצמם, מול מסד אמיתי.
 *
 * מזויפים רק המאמת של Google (`google-verifier.ts`, שנבדק לבדו ב-
 * `intake-api-google-verifier.test.ts`) והתלויות החיצוניות של ההכרעה (`liveDeps`). ההכרעה
 * עצמה היא הצינור הקיים (`handleWaIntake`), כמו שהג׳וב `WA_INTAKE` מריץ אותו. הטבלה "מי
 * עונה על כל תוצאה" נבדקת במלואה ב-`tests/unit/wa-relay.test.ts`; כאן נבדק שהנתיב מחבר
 * אותה ליומן: שמירה אחת לכל wamid, "ממתין" עד שיש הכרעה, ואז התשובה.
 *
 * **הזמנים נגזרים מהשעון האמיתי**, כמו ב-`email-pipeline.test.ts`: הנתיב קורא `new Date()`,
 * והגופים של Meta נבנים "לפני דקתיים" או "לפני עשר שניות" ביחס אליו.
 */

const CALLER = "relay@intake-test.iam.gserviceaccount.com";
const AUDIENCE = "https://tickets.test";
const OTHER_NUMBER = "300000000000009";

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = 24 * 60 * MIN;

vi.mock("@/lib/intake-api/google-verifier", () => ({
  /** "good" — שירות הקליטה; "stranger" — טוקן תקין של מי שאינו ברשימה; כל השאר נדחה */
  verifyGoogleIdToken: async (idToken: string, audience: string) => {
    if (idToken === "good") return { email: "relay@intake-test.iam.gserviceaccount.com", emailVerified: true, audience };
    if (idToken === "stranger") return { email: "someone@example.com", emailVerified: true, audience };
    throw new Error('unexpected "aud" claim value');
  },
}));

// ─────────────────────────────── גופים של Meta ───────────────────────────────

interface MetaMessage {
  from?: string;
  from_user_id?: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: Record<string, unknown>;
  audio?: Record<string, unknown>;
}

interface MetaValue {
  metadata: { display_phone_number: string; phone_number_id: string };
  contacts?: { profile?: { name: string }; wa_id: string; user_id?: string }[];
  messages?: MetaMessage[];
  statuses?: Record<string, unknown>[];
}

interface MetaBody {
  object: string;
  entry: { id: string; changes: { field: string; value: MetaValue }[] }[];
}

const FIXTURES = join(process.cwd(), "tests", "fixtures", "whatsapp");

function fixture(name: string): MetaBody {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as MetaBody;
}

function valueOf(body: MetaBody): MetaValue {
  const value = body.entry[0]?.changes[0]?.value;
  if (!value) throw new Error("fixture בלי value");
  return value;
}

type Kind = "text" | "image" | "audio";
const TEMPLATE: Record<Kind, string> = { text: "text-report", image: "image-caption", audio: "voice" };

interface Sent {
  from: string;
  /** כמה זמן לפני "עכשיו" ההודעה נכתבה */
  agoMs: number;
  kind?: Kind;
  /** הטקסט, או הכיתוב של תמונה; ברירת המחדל בטקסט — דיווח מלא */
  text?: string;
  mediaId?: string;
}

let now: number;
let wamidSeq = 0;

/**
 * גוף כמו ששירות הקליטה מעביר אותו: ה-webhook של Meta, כפי שהגיע. נבנה מהגופים האמיתיים
 * של הספייק W0, ומשתנים בו רק השולח, המזהה, הזמן והתוכן. בלי BSUID: הזיהוי לפי הטלפון.
 */
function webhook(sent: readonly Sent[], options: { phoneNumberId?: string } = {}): MetaBody {
  const body = fixture("text-report");
  const value = valueOf(body);
  value.metadata.phone_number_id = options.phoneNumberId ?? WORLD_PHONE_NUMBER_ID;
  value.contacts = [...new Set(sent.map((spec) => spec.from))].map((waId) => ({ profile: { name: "בודק" }, wa_id: waId }));
  value.messages = sent.map((spec) => {
    const kind = spec.kind ?? "text";
    const [template] = valueOf(fixture(TEMPLATE[kind])).messages ?? [];
    if (!template) throw new Error(`אין הודעה ב-${TEMPLATE[kind]}`);
    const message: MetaMessage = {
      ...template,
      from: spec.from,
      id: `wamid.relay-${wamidSeq++}`,
      timestamp: String(Math.floor((now - spec.agoMs) / SEC)),
    };
    delete message.from_user_id;
    if (kind === "text") message.text = { body: spec.text ?? FULL_REPORT };
    if (kind === "image") message.image = { ...template.image, id: spec.mediaId ?? "m-image", caption: spec.text };
    if (kind === "audio") message.audio = { ...template.audio, id: spec.mediaId ?? "m-voice" };
    return message;
  });
  return body;
}

function wamidsOf(body: MetaBody): string[] {
  return (valueOf(body).messages ?? []).map((message) => message.id);
}

/** סטטוס אחד על הודעה שהמערכת שלחה, מהגוף האמיתי של `failed` */
function statusBody(spec: { wamid: string; status: "delivered" | "read" | "failed"; phoneNumberId?: string }): MetaBody {
  const body = fixture("status-failed");
  const value = valueOf(body);
  value.metadata.phone_number_id = spec.phoneNumberId ?? WORLD_PHONE_NUMBER_ID;
  const [template] = value.statuses ?? [];
  value.statuses = [
    {
      ...template,
      id: spec.wamid,
      status: spec.status,
      timestamp: String(Math.floor(now / SEC)),
      ...(spec.status === "failed" ? {} : { errors: undefined }),
    },
  ];
  return body;
}

// ─────────────────────────────── הבקשות ───────────────────────────────

function intakeRequest(path: string, init: { method?: "GET" | "POST"; body?: unknown; token?: string | null } = {}): Request {
  const { method = "POST", body, token = "good" } = init;
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`${AUDIENCE}/api/intake/v1/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function readClaims(token: string | null = "good") {
  const response = await getClaims(intakeRequest("claims", { method: "GET", token }));
  return { status: response.status, json: await response.json() };
}

/** השאלה על צרור, כמו ששירות הקליטה שואל אותה — וגם כל שאלה חוזרת עליו */
async function askAbout(body: unknown, burstId = "burst-1", token: string | null = "good") {
  const response = await postMessages(
    intakeRequest("whatsapp/messages", { body: { version: 1, burstId, webhook: body }, token }),
  );
  return { status: response.status, retryAfter: response.headers.get("retry-after"), json: await response.json() };
}

async function sendRaw(path: "whatsapp/messages" | "whatsapp/statuses", body: unknown) {
  const handler = path === "whatsapp/messages" ? postMessages : postStatuses;
  const response = await handler(intakeRequest(path, { body }));
  return { status: response.status, json: await response.json() };
}

async function reportStatuses(body: MetaBody, token: string | null = "good") {
  const response = await postStatuses(intakeRequest("whatsapp/statuses", { body: { version: 1, webhook: body }, token }));
  return { status: response.status, json: await response.json() };
}

/**
 * ההכרעה של הצינור, כמו שהג׳וב `WA_INTAKE` מריץ אותה, על כל מה שממתין. וואטסאפ, המחלץ
 * והתמלול מזויפים (`liveDeps`); `mode` כברירת מחדל `live`.
 */
async function decide(overrides: Parameters<typeof liveDeps>[0] = {}) {
  const { deps } = liveDeps(overrides);
  const pending = await db.waMessage.findMany({
    where: { direction: "INBOUND", state: "PENDING" },
    select: { id: true },
    orderBy: { receivedAt: "asc" },
  });
  for (const row of pending) await handleWaIntake({ waMessageId: row.id }, { ...deps, now: new Date() });
}

const phoneOf = (waId: string) => `0${waId.slice(3)}`;

beforeEach(async () => {
  await resetDb();
  now = Date.now();
  vi.stubEnv("INTAKE_API_ENABLED", "1");
  vi.stubEnv("INTAKE_API_AUDIENCE", AUDIENCE);
  vi.stubEnv("INTAKE_API_CALLERS", CALLER);
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", WORLD_PHONE_NUMBER_ID);
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
  vi.stubEnv("WHATSAPP_INTAKE_ENABLED", "1");
  vi.stubEnv("WHATSAPP_INTAKE_NONPROD", "1");
  vi.stubEnv("WHATSAPP_INTAKE_MODE", "live");
  vi.stubEnv("WHATSAPP_INTAKE_PILOT_PHONES", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.$disconnect();
});

// ─────────────────────────────── האימות ───────────────────────────────

const ROUTES = [
  { route: "claims", call: (token: string | null) => readClaims(token) },
  { route: "whatsapp/messages", call: (token: string | null) => askAbout(webhook([{ from: "972500000999", agoMs: MIN }]), "burst-1", token) },
  { route: "whatsapp/statuses", call: (token: string | null) => reportStatuses(statusBody({ wamid: "wamid.x", status: "read" }), token) },
] as const;

describe.each(ROUTES)("RL-01 — $route: האימות לפני כל דבר אחר", ({ call }) => {
  /** שום דבר לא נרשם: לא גוף, לא פעימה, לא מספר */
  async function nothingTouched() {
    expect(await db.waWebhookEvent.count()).toBe(0);
    expect(await db.heartbeat.count()).toBe(0);
    expect(await db.waNumber.count()).toBe(0);
  }

  it("404 כשה-API כבוי — כך נראית כל סביבה שלא הפעילה אותו", async () => {
    vi.stubEnv("INTAKE_API_ENABLED", "");
    expect(await call("good")).toMatchObject({ status: 404, json: { status: "not_found" } });
    await nothingTouched();
  });

  it.each([
    ["בלי טוקן", null],
    ["טוקן שהמאמת דוחה", "forged"],
    ["טוקן תקין של מי שאינו ברשימה", "stranger"],
  ])("401 — %s", async (_name, token) => {
    expect(await call(token)).toMatchObject({ status: 401, json: { status: "unauthorized" } });
    await nothingTouched();
  });

  it("500 כשה-audience חסר: הגדרה שגויה אינה אישור", async () => {
    vi.stubEnv("INTAKE_API_AUDIENCE", "");
    expect(await call("good")).toMatchObject({ status: 500, json: { status: "misconfigured" } });
    await nothingTouched();
  });
});

// ─────────────────────────────── claims ───────────────────────────────

describe("RL-02 — claims: מי שולח פניות", () => {
  it("המשתמשים הפעילים שמורשים לוואטסאפ, בצורה שבה Meta מוסרת אותם, עם ה-BSUID הידוע", async () => {
    const withBsuid = await makeWaUser();
    await db.user.update({ where: { id: withBsuid.id }, data: { whatsappUserId: "IL.1000000000000000002" } });
    const plain = await makeWaUser();
    const inactive = await makeWaUser();
    await db.user.update({ where: { id: inactive.id }, data: { active: false } });
    const optedOut = await makeWaUser();
    await db.user.update({ where: { id: optedOut.id }, data: { whatsappIntakeEnabled: false } });

    const { status, json } = await readClaims();

    expect(status).toBe(200);
    expect(json).toEqual({
      version: 1,
      system: "tickets",
      generatedAt: expect.any(String),
      whatsapp: {
        phoneNumberId: WORLD_PHONE_NUMBER_ID,
        mode: "live",
        senders: [
          { phone: withBsuid.waId, bsuid: "IL.1000000000000000002" },
          { phone: plain.waId, bsuid: null },
        ],
      },
    });
    expect(Math.abs(new Date(json.generatedAt).getTime() - now)).toBeLessThan(MIN);
  });

  it("פיילוט: רק הטלפונים שברשימה, מתוך המורשים — אותו כלל של הזיהוי", async () => {
    const pilot = await makeWaUser();
    await makeWaUser();
    vi.stubEnv("WHATSAPP_INTAKE_PILOT_PHONES", phoneOf(pilot.waId));

    expect((await readClaims()).json.whatsapp.senders).toEqual([{ phone: pilot.waId, bsuid: null }]);
  });

  it("קליטה כבויה: המספר נמסר, המצב off, ואין שולחים — השירות אינו מעביר דבר", async () => {
    await makeWaUser();
    vi.stubEnv("WHATSAPP_INTAKE_ENABLED", "");

    expect((await readClaims()).json.whatsapp).toEqual({ phoneNumberId: WORLD_PHONE_NUMBER_ID, mode: "off", senders: [] });
  });

  it("מצב צל נמסר כמו שהוא: השירות שולח עותק וממשיך כרגיל", async () => {
    await makeWaUser();
    vi.stubEnv("WHATSAPP_INTAKE_MODE", "shadow");

    expect((await readClaims()).json.whatsapp).toMatchObject({ mode: "shadow", senders: [expect.any(Object)] });
  });

  it("בלי טוקן: אין מספר ואין שולחים, ואין שורת מספר", async () => {
    await makeWaUser();
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");

    expect((await readClaims()).json.whatsapp).toEqual({ phoneNumberId: null, mode: "live", senders: [] });
    expect(await db.waNumber.count()).toBe(0);
  });

  it("כל קריאה היא פעימה, והראשונה היא גם הפעם שבה המערכת רואה את המספר", async () => {
    await readClaims();

    const heartbeat = await getHeartbeat(HEARTBEAT.intakeClaims);
    expect(Math.abs((heartbeat?.getTime() ?? 0) - now)).toBeLessThan(MIN);
    const number = await db.waNumber.findUniqueOrThrow({ where: { phoneNumberId: WORLD_PHONE_NUMBER_ID } });
    expect(Math.abs(number.activatedAt.getTime() - now)).toBeLessThan(MIN);
    // מספר חדש מזמין בדיקה מול Meta מיד (`ensureWaNumber`)
    expect(await db.job.count({ where: { type: JOB_TYPES.waHealth } })).toBe(1);

    await readClaims();
    expect(await db.waNumber.count()).toBe(1);
    expect(await db.job.count({ where: { type: JOB_TYPES.waHealth } })).toBe(1);
  });
});

// ─────────────────────────────── messages ───────────────────────────────

describe("RL-03/RL-04 — השאלה על צרור", () => {
  let world: WaWorld;

  beforeEach(async () => {
    world = await seedWaWorld();
    // ההפעלה יממה לפני "עכשיו": כל ההודעות של הבדיקות אחריה
    await db.waNumber.update({ where: { id: world.numberId }, data: { activatedAt: new Date(now - DAY) } });
  });

  describe("400 — מה שלא יתקבל גם בפעם הבאה, ושום דבר לא נרשם", () => {
    it.each([
      ["גוף שאינו JSON", "{not json", "גוף שאינו JSON"],
      ["גרסה אחרת של החוזה", { version: 2, burstId: "b", webhook: {} }, "version"],
      ["בלי burstId", { version: 1, webhook: {} }, "burstId"],
      ["webhook שאינו אובייקט", { version: 1, burstId: "b", webhook: "text" }, "webhook"],
      ["webhook שאינו במבנה של Meta", { version: 1, burstId: "b", webhook: { hello: "world" } }, "אינו במבנה של Meta"],
    ])("%s", async (_name, body, issue) => {
      const { status, json } = await sendRaw("whatsapp/messages", body);
      expect(status).toBe(400);
      expect(json.status).toBe("invalid");
      expect(json.issues.join(" ")).toContain(issue);
      expect(await db.waWebhookEvent.count()).toBe(0);
    });

    it("סטטוס בבקשת הודעות — יש לו נתיב משלו", async () => {
      const { status, json } = await askAbout(statusBody({ wamid: "wamid.x", status: "read" }));
      expect(status).toBe(400);
      expect(json.issues).toContain("סטטוס אינו חלק מהבקשה");
      expect(await db.waWebhookEvent.count()).toBe(0);
    });
  });

  describe("409 — מספר אחר: טעות בהגדרה של אחד הצדדים, ואינו נרשם", () => {
    it("הודעה למספר שהמערכת אינה משרתת", async () => {
      const user = await makeWaUser();
      const { status, json } = await askAbout(webhook([{ from: user.waId, agoMs: 2 * MIN }], { phoneNumberId: OTHER_NUMBER }));
      expect({ status, json }).toEqual({ status: 409, json: { status: "wrong_number" } });
      expect(await db.waWebhookEvent.count()).toBe(0);
      expect(await db.waMessage.count()).toBe(0);
    });

    it("בלי טוקן המערכת אינה משרתת אף מספר", async () => {
      vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
      const user = await makeWaUser();
      expect((await askAbout(webhook([{ from: user.waId, agoMs: 2 * MIN }]))).status).toBe(409);
      expect(await db.waWebhookEvent.count()).toBe(0);
    });
  });

  it("שולח שאינו מורשה מוכרע כבר בשאלה הראשונה, וחוזר לשירות", async () => {
    const body = webhook([{ from: "972500000999", agoMs: 2 * MIN }]);
    const [wamid] = wamidsOf(body);

    const answer = await askAbout(body);

    expect(answer).toMatchObject({
      status: 200,
      json: { status: "decided", mode: "live", messages: [{ id: wamid, verdict: "declined", outcome: "IGNORED_UNAUTHORIZED" }] },
    });
  });

  it("קליטה כבויה: כל הודעה מוכרעת מיד וחוזרת לשירות", async () => {
    vi.stubEnv("WHATSAPP_INTAKE_ENABLED", "");
    const user = await makeWaUser();
    const body = webhook([{ from: user.waId, agoMs: 2 * MIN }]);
    const [wamid] = wamidsOf(body);

    expect(await askAbout(body)).toMatchObject({
      status: 200,
      json: { status: "decided", mode: "off", messages: [{ id: wamid, verdict: "declined", outcome: "IGNORED_DISABLED" }] },
    });
  });

  it("דיווח: 'ממתין' עד שהצינור מכריע, ואז המערכת עונה — ואותה שאלה שוב אינה שומרת פעם שנייה", async () => {
    const user = await makeWaUser();
    const body = webhook([{ from: user.waId, agoMs: 2 * MIN }]);
    const [wamid] = wamidsOf(body);

    // השקט של הצרור כבר נגמר: ההכרעה זמינה מיד, והשירות שואל שוב אחרי המינימום
    expect(await askAbout(body)).toMatchObject({ status: 202, retryAfter: "5", json: { status: "pending" } });
    expect(await askAbout(body)).toMatchObject({ status: 202, retryAfter: "5" });
    expect(await db.waWebhookEvent.count()).toBe(1);
    expect(await db.waMessage.count({ where: { direction: "INBOUND" } })).toBe(1);

    await decide();
    const answer = await askAbout(body);

    expect(answer).toMatchObject({ status: 200, retryAfter: null });
    expect(answer.json).toEqual({
      status: "decided",
      mode: "live",
      messages: [{ id: wamid, verdict: "claimed", outcome: "DRAFT_CREATED" }],
    });
    expect(await db.ticket.count({ where: { isDraft: true } })).toBe(1);
    expect(await db.waWebhookEvent.count()).toBe(1);
  });

  it("Retry-After הוא מה שנשאר מהשקט של הצרור, ולא מספר קבוע", async () => {
    const user = await makeWaUser();
    const answer = await askAbout(webhook([{ from: user.waId, agoMs: 10 * SEC }]));

    expect(answer.status).toBe(202);
    // 90 שניות שקט, 10 מהן עברו, ועוד 2 של מרווח (`retryAfterSeconds`); הזמן בגוף בשניות שלמות
    expect(Number(answer.retryAfter)).toBeGreaterThanOrEqual(75);
    expect(Number(answer.retryAfter)).toBeLessThanOrEqual(82);
  });

  it("מצב צל: ההכרעה נרשמת, אין טיוטה, וכל הודעה חוזרת לשירות", async () => {
    vi.stubEnv("WHATSAPP_INTAKE_MODE", "shadow");
    const user = await makeWaUser();
    const body = webhook([{ from: user.waId, agoMs: 2 * MIN }]);
    const [wamid] = wamidsOf(body);

    await askAbout(body);
    await decide({ mode: "shadow" });

    expect((await askAbout(body)).json).toEqual({
      status: "decided",
      mode: "shadow",
      messages: [{ id: wamid, verdict: "declined", outcome: "DRAFT_CREATED" }],
    });
    expect(await db.ticket.count()).toBe(0);
    expect(await db.waMessage.count({ where: { direction: "OUTBOUND" } })).toBe(0);
  });

  it("בלי 'תקלה' ובלי טיוטה פתוחה: חוזר לשירות, והמערכת לא עונה", async () => {
    const user = await makeWaUser();
    const body = webhook([{ from: user.waId, agoMs: 2 * MIN, text: "מתי אתה מגיע?" }]);
    const [wamid] = wamidsOf(body);

    await askAbout(body);
    await decide();

    expect((await askAbout(body)).json.messages).toEqual([{ id: wamid, verdict: "declined", outcome: "IGNORED_NO_KEYWORD" }]);
    expect(await db.waMessage.count({ where: { direction: "OUTBOUND" } })).toBe(0);
  });

  it("ההסבר החד-פעמי (§7 שורה 98): המערכת עונה על הטקסט וההקלטה, והתמונה חוזרת לשירות", async () => {
    const user = await makeWaUser();
    // צרור ראשון: טיוטה, והאישור עליה יצא אל השולח
    await askAbout(webhook([{ from: user.waId, agoMs: 10 * MIN }]), "burst-1");
    await decide();
    await db.waMessage.updateMany({ where: { direction: "OUTBOUND" }, data: { state: "SENT", sentAt: new Date(now - 5 * MIN) } });

    const chat = webhook([
      { from: user.waId, agoMs: 2 * MIN, text: "מתי אתה מגיע?" },
      { from: user.waId, agoMs: 2 * MIN - SEC, kind: "image", mediaId: "m-photo" },
      { from: user.waId, agoMs: 2 * MIN - 2 * SEC, kind: "audio", mediaId: "m-voice" },
    ]);
    const [text, image, audio] = wamidsOf(chat);
    expect((await askAbout(chat, "burst-2")).status).toBe(202);
    await decide({ media: { "m-photo": { bytes: JPEG, mimeType: "image/jpeg" }, "m-voice": voice("אני בבית אחרי חמש") } });

    expect((await askAbout(chat, "burst-2")).json).toEqual({
      status: "decided",
      mode: "live",
      messages: [
        { id: text, verdict: "claimed", outcome: "IGNORED_NO_KEYWORD" },
        // תמונה אינה מה שההסבר עונה עליו: אולי זו תעודת משלוח, ומסלול המסמכים מטפל בה
        { id: image, verdict: "declined", outcome: "IGNORED_NO_KEYWORD" },
        { id: audio, verdict: "claimed", outcome: "IGNORED_NO_KEYWORD" },
      ],
    });
    // ההסבר עצמו הוא הודעה אחת, תגובה לצרור
    expect(
      await db.waMessage.count({ where: { direction: "OUTBOUND", repliesTo: { is: { wamid: { in: [text!, image!, audio!] } } } } }),
    ).toBe(1);
  });

  it("הודעה שהצינור מיצה עליה את הניסיונות: FAILED, וחוזרת לשירות", async () => {
    const user = await makeWaUser();
    const body = webhook([{ from: user.waId, agoMs: 2 * MIN }]);
    const [wamid] = wamidsOf(body);
    await askAbout(body);
    // כך הצינור משאיר הודעה שלא הוכרעה אחרי שמיצה את הניסיונות (`wa-intake.ts`)
    await db.waMessage.updateMany({ where: { direction: "INBOUND" }, data: { state: "FAILED", nextAttemptAt: null } });

    expect((await askAbout(body)).json.messages).toEqual([{ id: wamid, verdict: "declined", outcome: "FAILED" }]);
  });

  it("גוף שנשמר ולא פוענח (הפענוח נכשל באמצע): השאלה החוזרת מפענחת אותו, ואינה שומרת עותק", async () => {
    const user = await makeWaUser();
    const body = webhook([{ from: user.waId, agoMs: 2 * MIN }]);
    await recordWebhookEvent(JSON.stringify(body));

    expect((await askAbout(body)).status).toBe(202);
    expect(await db.waWebhookEvent.count()).toBe(1);
    expect(await db.waMessage.count({ where: { direction: "INBOUND", state: "PENDING" } })).toBe(1);
  });
});

// ─────────────────────────────── statuses ───────────────────────────────

describe("RL-05 — מצב המסירה של התשובות שהמערכת שלחה", () => {
  let world: WaWorld;

  beforeEach(async () => {
    world = await seedWaWorld();
  });

  async function sentReply(wamid: string) {
    return db.waMessage.create({
      data: { direction: "OUTBOUND", state: "SENT", numberId: world.numberId, type: "text", wamid, sentAt: new Date(now - MIN) },
    });
  }

  it("delivered ו-read נרשמים על ההודעה", async () => {
    const reply = await sentReply("wamid.out-1");

    expect(await reportStatuses(statusBody({ wamid: "wamid.out-1", status: "delivered" }))).toEqual({
      status: 200,
      json: { status: "recorded" },
    });
    await reportStatuses(statusBody({ wamid: "wamid.out-1", status: "read" }));

    const row = await db.waMessage.findUniqueOrThrow({ where: { id: reply.id } });
    expect(row.deliveredAt?.getTime()).toBe(Math.floor(now / SEC) * SEC);
    expect(row.readAt?.getTime()).toBe(Math.floor(now / SEC) * SEC);
  });

  it("failed: ההודעה נכשלה, עם הקוד והסיבה של Meta", async () => {
    const reply = await sentReply("wamid.out-1");

    await reportStatuses(statusBody({ wamid: "wamid.out-1", status: "failed" }));

    expect(await db.waMessage.findUniqueOrThrow({ where: { id: reply.id } })).toMatchObject({
      state: "FAILED",
      errorCode: 131031,
      detail: "וואטסאפ: Business Account locked",
    });
  });

  it("סטטוס על הודעה שאינה של המערכת, או על מספר אחר: נענה, ואינו משנה דבר", async () => {
    const reply = await sentReply("wamid.out-1");

    expect((await reportStatuses(statusBody({ wamid: "wamid.not-ours", status: "failed" }))).status).toBe(200);
    expect(
      (await reportStatuses(statusBody({ wamid: "wamid.out-1", status: "failed", phoneNumberId: OTHER_NUMBER }))).status,
    ).toBe(200);

    expect(await db.waMessage.findUniqueOrThrow({ where: { id: reply.id } })).toMatchObject({ state: "SENT", errorCode: null });
  });

  it("400 — הודעה בבקשת סטטוסים", async () => {
    const user = await makeWaUser();
    const { status, json } = await sendRaw("whatsapp/statuses", { version: 1, webhook: webhook([{ from: user.waId, agoMs: MIN }]) });

    expect(status).toBe(400);
    expect(json.issues).toContain("הודעה אינה חלק מהבקשה");
    expect(await db.waMessage.count({ where: { direction: "INBOUND" } })).toBe(0);
  });
});
