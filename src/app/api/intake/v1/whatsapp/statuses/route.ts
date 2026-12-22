import { relayStatusesSchema } from "@/lib/intake-api/contract";
import { guardIntakeRequest, readIntakeBody } from "@/lib/intake-api/http";
import { captureError, logInfo, logWarn } from "@/lib/observability/log";
import { relayWhatsappStatuses } from "@/lib/services/wa-relay";

/**
 * מצב המסירה של התשובות שהמערכת שלחה, משירות הקליטה (`docs/intake-relay.md`,
 * "statuses"). סטטוס שאינו של הודעה שלה נספר ומתעלמים ממנו, ואינו שגיאה.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const guard = await guardIntakeRequest(request);
  if (!guard.ok) return guard.response;
  const body = await readIntakeBody(request, relayStatusesSchema);
  if (!body.ok) return body.response;

  try {
    const result = await relayWhatsappStatuses(body.data);
    if (result.kind === "invalid") {
      logWarn("intake.relay.invalid", { route: "statuses", issues: result.issues.slice(0, 5).join(" | ").slice(0, 500) });
      return Response.json({ status: "invalid", issues: result.issues }, { status: 400 });
    }
    logInfo("intake.relay.statuses", { applied: result.applied, ignored: result.ignored });
    return Response.json({ status: "recorded" });
  } catch (error) {
    captureError(error, { tags: { area: "intake_api", route: "statuses" } });
    return Response.json({ status: "error" }, { status: 500 });
  }
}
