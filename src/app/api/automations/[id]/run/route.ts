import { requireAuth } from "@/lib/auth";
import { handle } from "@/lib/api";
import { consumeRateLimitWindow } from "@/lib/rate-limit";
import { runAutomationNow } from "@/lib/scheduler";
import { logAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * D36 (audit §21) — le déclenchement manuel consomme des crédits réels
 * (LIVRABLE + QUESTION_AGENT par exécution de rapport) : limitation de débit
 * persistée comme les autres points d'entrée payants (agent 40/5 min,
 * transcription 12/5 min) — un EMPLOYE ne peut plus vider les crédits de
 * l'organisation en martelant le bouton. maxDuration explicite : la synthèse
 * (chatComplete + PDF + stockage) est longue — sans elle, le timeout
 * plateforme tuait la requête en pleine exécution et le AutomationRun restait
 * EN_COURS pour toujours (aucun balayeur n'existe).
 */
const RUN_LIMIT = 10;
const RUN_WINDOW_MS = 5 * 60 * 1000;

/** Déclenchement manuel réel : le rapport honnête de l'exécution est retourné. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!["PROPRIETAIRE", "ADMINISTRATEUR", "EMPLOYE"].includes(auth.role)) throw new Error("forbidden");
    const rl = await consumeRateLimitWindow(`AUTOMATIONS_RUN:${auth.organization.id}:${auth.user.id}`, RUN_LIMIT, RUN_WINDOW_MS);
    if (!rl.allowed) {
      return Response.json({ error: "trop_de_tentatives", retryAfterSeconds: rl.retryAfterSeconds }, { status: 429 });
    }
    const { id } = await ctx.params;
    const run = await runAutomationNow(id, auth.organization.id);
    await logAudit({
      organizationId: auth.organization.id,
      userId: auth.user.id,
      action: "AUTOMATISATION_EXECUTEE_MANUELLE",
      entityType: "AutomationRun",
      entityId: run?.id ?? undefined,
      after: { status: run?.status, report: run?.report?.slice(0, 300) },
    });
    return { run };
  });
}
