import { after } from "next/server";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { handle } from "@/lib/api";
import { ingestDocument } from "@/lib/pipeline/ingest";
import { uploadThingConfigured, utReadObject, fileKeyOfRef, isUploadThingRef } from "@/lib/storage/uploadthing";

const MAX_SIZE = 25 * 1024 * 1024;

/**
 * Limite de corps de requête Vercel : 4,5 Mo par appel de fonction (contrat
 * plateforme documenté). Le multipart passant par le serveur est plafonné
 * légèrement en dessous ; au-delà, le dépôt DIRECT navigateur → UploadThing
 * (D41) est la voie produit — il ne traverse pas la fonction.
 */
const LIMITE_CORPS_VERCEL = 4 * 1024 * 1024;

export const dynamic = "force-dynamic";
// Vercel : le traitement lourd (parse + OCR + classification + archivage) poursuit
// APRÈS la réponse via after(), dans la limite de durée de la fonction
// (300 s en plan Pro — 60 s en Hobby, à documenter). La reprise après incident est
// assurée par le worker Cron (jobs RETRY_PROGRAMME), voir /api/cron/tick.
export const maxDuration = 300;

/** Production sans stockage central configuré (ET sans repli dev explicite) :
 *  la panne est annoncée AU DÉPÔT, pas découverte en arrière-plan. */
function stockageNonConfigureEnProduction(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    process.env.HESYD_STORAGE !== "local" &&
    !uploadThingConfigured()
  );
}

/** GET — sonde du mode de dépôt pour l'interface : le dépôt direct n'est proposé
 *  que si UploadThing est réellement configuré (sinon multipart, dev/E2E). */
export async function GET() {
  return handle(async () => {
    await requireAuth();
    return { depotDirect: uploadThingConfigured() };
  });
}

/** Dépôt web réel : deux voies d'entrée, UN pipeline.
 *
 *  1. DEPÔT DIRECT (production) : le navigateur a monté les octets vers
 *     UploadThing (routeur /api/uploadthing) ; la requête porte la référence
 *     `ref` = "utfs://<fileKey>" en JSON + nom/MIME/taille. La preuve
 *     d'appartenance DEPOT_DIRECT (journal, < 1 h, cette organisation) est
 *     exigée — aucune ingestion d'octets d'une autre organisation.
 *  2. MULTIPART classique (développement/E2E, stockage local explicite) :
 *     le fichier traverse le serveur — plafonné sous la limite de corps
 *     Vercel (4,5 Mo) quand la route tourne sur Vercel.
 *
 *  Dans les deux cas : validation complète, réception persistée, pipeline
 *  d'archivage confirmé en arrière-plan (after) — réponse immédiate honnête. */
export async function POST(req: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!["PROPRIETAIRE", "ADMINISTRATEUR", "EMPLOYE"].includes(auth.role)) throw new Error("forbidden");

    // Panne annoncée au dépôt (jamais découverte en arrière-plan) :
    // production + ni stockage central ni repli dev explicite.
    if (stockageNonConfigureEnProduction()) throw new Error("stockage_non_configure_production");

    const contentType = req.headers.get("content-type") ?? "";

    let originalFilename: string;
    let mime: string;
    let data: Buffer;
    let clientId: string | null;
    let groupId: string | null;
    let caption: string | undefined;

    if (contentType.includes("application/json")) {
      // ——— Voie 1 : confirmation d'un dépôt direct UploadThing ———
      const body = (await req.json().catch(() => null)) as
        | { ref?: string; name?: string; mime?: string; size?: number; clientId?: string; groupId?: string; caption?: string }
        | null;
      const ref = body?.ref ?? "";
      if (!isUploadThingRef(ref)) throw new Error("reference_depot_direct_invalide");
      const name = body?.name?.trim();
      if (!name) throw new Error("fichier_absent");
      const tailleDeclaree = Number(body?.size ?? 0);
      if (tailleDeclaree <= 0 || tailleDeclaree > MAX_SIZE) throw new Error("taille_refusee");

      // Preuve d'appartenance : le journal DEPOT_DIRECT de CETTE organisation
      // doit porter cette fileKey (< 1 h). Sans preuve → refus honnête.
      const preuve = await db.processingLog.findFirst({
        where: {
          organizationId: auth.organization.id,
          step: "DEPOT_DIRECT",
          createdAt: { gte: new Date(Date.now() - 3600_000) },
          details: { contains: `"key":"${fileKeyOfRef(ref)}"` },
        },
        select: { id: true },
      });
      if (!preuve) throw new Error("reference_depot_non_prouvee");

      // Lecture réelle des octets depuis UploadThing (URL signée, serveur).
      data = await utReadObject(ref);
      if (data.length === 0 || data.length > MAX_SIZE) throw new Error("taille_refusee");
      originalFilename = name;
      mime = body?.mime?.trim() || "application/octet-stream";
      clientId = body?.clientId?.trim() || null;
      groupId = body?.groupId?.trim() || null;
      caption = body?.caption?.trim() || undefined;
    } else {
      // ——— Voie 2 : multipart (développement/E2E) ———
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new Error("fichier_absent");
      if (file.size === 0 || file.size > MAX_SIZE) throw new Error("taille_refusee");
      // Vercel rejette lui-même (> 4,5 Mo) avant la route : la limite est
      // annoncée franchement, le dépôt direct est la voie au-delà.
      const surVercel = process.env.VERCEL === "1" || process.env.VERCEL === "true";
      if (surVercel && file.size > LIMITE_CORPS_VERCEL) throw new Error("taille_superieure_limite_plateforme");
      originalFilename = file.name;
      mime = file.type || "application/octet-stream";
      data = Buffer.from(await file.arrayBuffer());
      clientId = (form.get("clientId") as string) || null;
      groupId = (form.get("groupId") as string) || null;
      caption = (form.get("caption") as string) || undefined;
    }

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
        originalFilename,
        mime,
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
