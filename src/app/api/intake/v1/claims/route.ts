import { guardIntakeRequest } from "@/lib/intake-api/http";
import { captureError, logInfo } from "@/lib/observability/log";
import { buildWhatsappClaims } from "@/lib/services/wa-relay";

/**
 * מי שולח פניות בוואטסאפ, לשירות הקליטה (`docs/intake-relay.md`, "claims"). השירות
 * שומר את התשובה כתמונת מצב ומעביר רק הודעות של השולחים שבה.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const guard = await guardIntakeRequest(request);
  if (!guard.ok) return guard.response;
  try {
    const claims = await buildWhatsappClaims(new Date());
    logInfo("intake.relay.claims", {
      caller: guard.caller,
      mode: claims.whatsapp.mode,
      configured: claims.whatsapp.phoneNumberId !== null,
      senders: claims.whatsapp.senders.length,
    });
    return Response.json(claims);
  } catch (error) {
    captureError(error, { tags: { area: "intake_api", route: "claims" } });
    return Response.json({ status: "error" }, { status: 500 });
  }
}
