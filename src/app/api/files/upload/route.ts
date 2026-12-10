import { after } from "next/server";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { handle } from "@/lib/api";
import { ingestDocument } from "@/lib/pipeline/ingest";

const MAX_SIZE = 25 * 1024 * 1024;

export const dynamic = "force-dynamic";
// Vercel : le traitement lourd (parse + OCR + classification + archivage) poursuit
// APRÈS la réponse via after(), dans la limite de durée de la fonction
// (300 s en plan Pro — 60 s en Hobby, à documenter). La reprise après incident est
// assurée par le worker Cron (jobs RETRY_PROGRAMME), voir /api/cron/tick.
export const maxDuration = 300;

/** Dépôt web réel : multipart, validation complète, pipeline d'archivage confirmé.
 *  La réponse revient immédiatement (réception acceptée) ; le pipeline documentaire
 *  exécute en arrière-plan — le registre reflète l'état réel à chaque étape. */
export async function POST(req: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!["PROPRIETAIRE", "ADMINISTRATEUR", "EMPLOYE"].includes(auth.role)) throw new Error("forbidden");

    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("fichier_absent");
    if (file.size === 0 || file.size > MAX_SIZE) throw new Error("taille_refusee");

    const clientId = (form.get("clientId") as string) || null;
    const groupId = (form.get("groupId") as string) || null;
    const caption = (form.get("caption") as string) || undefined;

    // Destination par défaut (décision provisioning : « le premier dépôt sans
    // configuration a toujours une destination ») : un dépôt web sans client
    // ni groupe explicites est rattaché au groupe « Dépots directs » créé à
    // l'inscription (client « Général »). Le rattachement reste explicite et
    // auditable ; sans ce groupe, le fichier passe honnêtement À VÉRIFIER.
    let resolvedGroupId = groupId;
    let resolvedClientId = clientId;
    if (!resolvedGroupId && !resolvedClientId) {
      const depot = await db.waGroup.findFirst({
        where: { organizationId: auth.organization.id, code: "DEPOTS_DIRECTS" },
      });
      if (depot) resolvedGroupId = depot.id;
    }

    if (resolvedGroupId) {
      const group = await db.waGroup.findFirst({ where: { id: resolvedGroupId, organizationId: auth.organization.id } });
      if (!group) throw new Error("groupe_inconnu");
    } else if (resolvedClientId) {
      const client = await db.client.findFirst({ where: { id: resolvedClientId, organizationId: auth.organization.id } });
      if (!client) throw new Error("client_inconnu");
    }

    const data = Buffer.from(await file.arrayBuffer());

    // Traitement APRÈS réponse (after — Next.js 16) : le client reçoit une
    // confirmation de réception immédiate ; le pipeline persiste lui-même la
    // réception (EN_TRAITEMENT) puis son état réel à chaque étape. En cas
    // d'échec, la réception est marquée ERREUR_REPRENABLE par ingestDocument
    // et le worker Cron la reprend (retryReception) — aucun traitement n'est
    // perdu et aucun succès n'est déclaré sans preuve.
    after(() => {
      ingestDocument({
        organizationId: auth.organization.id,
        orgSlug: auth.organization.slug,
        originalFilename: file.name,
        mime: file.type || "application/octet-stream",
        data,
        source: "DEPOT_WEB",
        clientId: resolvedClientId,
        groupId: resolvedGroupId,
        caption,
        createdById: auth.user.id,
      }).catch((e: unknown) => {
        // Trace serveur honnête — l'état réel (réception/registre) est déjà
        // persisté par le pipeline ; le Cron de reprise s'en chargera.
        console.error("[upload] traitement en arrière-plan échoué:", e instanceof Error ? e.message : e);
      });
    });

    return {
      status: "EN_TRAITEMENT",
      async: true,
      message: "reception_enregistree_traitement_en_cours",
    };
  });
}
