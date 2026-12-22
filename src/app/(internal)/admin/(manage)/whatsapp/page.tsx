import Link from "next/link";
import { cardClasses } from "@/components/ui/card";
import { Chip, type ChipTone } from "@/components/ui/chip";
import { Banner } from "@/components/ui/message";
import { requireUser } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { he } from "@/lib/he";
import { type WhatsappScreen, getWhatsappScreen } from "@/lib/services/wa-number";
import { CONTENT_WIDTH, LINK, PAGE_X, TITLE_DESCRIPTIVE } from "@/lib/ui";
import type { WaIssue } from "@/lib/whatsapp/connection-issue";

export const metadata = { title: `${he.whatsappAdmin.title} — ${he.app.name}` };

/**
 * מסך 17 — הוואטסאפ (אפיון 1.5; DESIGN.md § מסך 17): מסך מצב, האם הקליטה בוואטסאפ
 * עובדת. אין בו פעולות: את המספר מחזיק שירות הקליטה, והמספר והטוקן מוגדרים בסביבה.
 * מנהל מערכת בלבד — השער ב-`(manage)/layout.tsx`, והשירות אוכף שוב.
 */
export default async function WhatsappAdminPage() {
  const actor = await requireUser();
  const screen = await getWhatsappScreen(actor);
  const { number } = screen;

  return (
    <div className={`flex flex-col gap-3 py-3 ${PAGE_X} ${CONTENT_WIDTH}`}>
      <div>
        <Link href="/admin" className={`text-sm ${LINK}`}>
          ← {he.admin.title}
        </Link>
        <h1 className={TITLE_DESCRIPTIVE}>{he.whatsappAdmin.title}</h1>
      </div>

      {!screen.configured ? <Banner tone="info">{he.whatsappAdmin.notConfigured}</Banner> : null}

      {number ? (
        <section className={cardClasses("flex flex-col gap-2")}>
          <h2 className={TITLE_DESCRIPTIVE}>{he.whatsappAdmin.numberTitle}</h2>
          <div className="flex flex-col gap-1">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-semibold" dir="ltr">
                {number.displayPhone ?? number.phoneNumberId}
              </span>
              {number.status ? (
                <Chip tone={STATUS_TONE[number.status]}>{he.whatsappAdmin.status[number.status]}</Chip>
              ) : null}
            </p>
            {number.verifiedName ? <p className="text-sm text-muted">{number.verifiedName}</p> : null}
          </div>
          {number.status === "ERROR" ? <Banner tone="danger">{issueText(number.issue)}</Banner> : null}
        </section>
      ) : null}

      <section className={cardClasses("flex flex-col gap-2")}>
        <h2 className={TITLE_DESCRIPTIVE}>{he.whatsappAdmin.intakeTitle}</h2>
        <Detail label={he.whatsappAdmin.lastMessage}>
          {screen.lastMessageAt ? formatDateTime(screen.lastMessageAt) : he.whatsappAdmin.noMessages}
        </Detail>
        <Detail label={he.whatsappAdmin.lastClaims}>
          {screen.lastClaimsAt ? formatDateTime(screen.lastClaimsAt) : he.whatsappAdmin.claimsNeverRead}
        </Detail>
        <Detail label={he.whatsappAdmin.mode}>
          <ModeValue mode={screen.mode} />
        </Detail>
        <Detail label={he.whatsappAdmin.unidentified}>
          <span className={screen.unidentified > 0 ? "font-semibold text-warning" : undefined}>{screen.unidentified}</span>
        </Detail>
      </section>
    </div>
  );
}

/** "פעיל" ירוק, "תקלה" אדומה (DESIGN.md § מסך 17) */
const STATUS_TONE: Record<"CONNECTED" | "ERROR", ChipTone> = {
  CONNECTED: "success",
  ERROR: "danger",
};

/** "בצל" מקבל את ההסבר שהאפיון מצמיד לו — בלעדיו אין דרך לדעת שהמערכת אינה עונה */
function ModeValue({ mode }: { mode: WhatsappScreen["mode"] }) {
  return (
    <>
      <span>{he.whatsappAdmin.modes[mode]}</span>
      {mode === "shadow" ? <span className="text-muted">({he.whatsappAdmin.shadowExplained})</span> : null}
    </>
  );
}

/** שורת פרט: התווית מעומעמת, והערך צמוד אחריה (DESIGN.md § Layout — בלי דחיפה לקצה) */
function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm">
      <span className="text-muted">{label}:</span>
      {children}
    </p>
  );
}

/** הנוסח של התקלה — מהקוד שנשמר (`whatsapp/connection-issue.ts`), לפי טבלת האפיון */
function issueText(issue: WaIssue | null): string {
  const texts = he.whatsappAdmin.issue;
  if (!issue) return texts.check_failed("—");
  return issue.code === "check_failed" ? texts.check_failed(issue.error) : texts[issue.code];
}
