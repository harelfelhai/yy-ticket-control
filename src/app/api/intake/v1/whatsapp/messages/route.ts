import { relayMessagesSchema } from "@/lib/intake-api/contract";
import { guardIntakeRequest, readIntakeBody } from "@/lib/intake-api/http";
import { captureError, logInfo, logWarn } from "@/lib/observability/log";
import { relayWhatsappMessages } from "@/lib/services/wa-relay";

/**
 * שאלה על צרור משירות הקליטה (`docs/intake-relay.md`, "messages"): 202 "ממתין" עד
 * שההודעות הוכרעו, ואז 200 עם מי עונה על כל הודעה. כל תקלה לא צפויה היא 500, כלומר
 * "נסה שוב", ולא הכרעה: השירות מחזיק בהודעות עד שיש עליהן תשובה.
 *
 * ה-wamid מכיל את הטלפון של השולח, ולכן אינו נרשם בלוג. `burstId` הוא המזהה של השירות.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const guard = await guardIntakeRequest(request);
  if (!guard.ok) return guard.response;
  const body = await readIntakeBody(request, relayMessagesSchema);
  if (!body.ok) return body.response;
  const { burstId } = body.data;

  try {
    const result = await relayWhatsappMessages(body.data);
    switch (result.kind) {
      case "invalid":
        logWarn("intake.relay.invalid", { burstId, issues: result.issues.slice(0, 5).join(" | ").slice(0, 500) });
        return Response.json({ status: "invalid", issues: result.issues }, { status: 400 });
      case "wrong_number":
        logWarn("intake.relay.wrong_number", { burstId });
        return Response.json({ status: "wrong_number" }, { status: 409 });
      case "pending":
        // שאלה חוזרת על אותו צרור אינה נרשמת: רק הפעם הראשונה, כשההודעות נשמרו
        if (result.recorded) logInfo("intake.relay.received", { burstId, retryAfterSec: result.retryAfterSec });
        return Response.json(
          { status: "pending" },
          { status: 202, headers: { "Retry-After": String(result.retryAfterSec) } },
        );
      case "decided": {
        const claimed = result.messages.filter((message) => message.verdict === "claimed").length;
        logInfo("intake.relay.decided", {
          burstId,
          mode: result.mode,
          messages: result.messages.length,
          claimed,
          declined: result.messages.length - claimed,
        });
        return Response.json({ status: "decided", mode: result.mode, messages: result.messages });
      }
    }
  } catch (error) {
    captureError(error, { tags: { area: "intake_api", route: "messages", burstId } });
    return Response.json({ status: "error" }, { status: 500 });
  }
}
