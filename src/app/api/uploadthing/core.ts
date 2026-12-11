import { createUploadthing, type FileRouter } from "uploadthing/next";
import { requireAuth } from "@/lib/auth";

/**
 * Routeur du DÉPÔT DIRECT navigateur → UploadThing (D41 — correctif déploiement).
 *
 * Pourquoi : Vercel plafonne le corps de requête d'une fonction serveur à
 * 4,5 Mo — tout document plus gros est rejeté (413) AVANT d'atteindre la route
 * multipart. Le dépôt direct fait monter les octets du NAVIGATEUR vers
 * UploadThing (présignature), puis la route /api/files/upload reçoit la
 * référence `utfs://<fileKey>` et déroule le pipeline inchangé.
 *
 * Garde d'authentification identique au multipart : session obligatoire,
 * rôles EMPLOYE+. Aucune validation de contenu ici (ni MIME ni signature) :
 * le pipeline d'ingest reste l'unique porte de validation réelle — le routeur
 * n'accepte que la taille maximale produit (25 Mo, même plafond que la route).
 *
 * `onUploadComplete` persiste une preuve d'appartenance (journal DEPOT_DIRECT
 * avec fileKey + organisation + utilisateur) : la confirmation /api/files/upload
 * vérifie que la référence vient BIEN de cette organisation (aucune ingestion
 * d'octets d'une autre organisation via une fileKey devinée).
 */
const f = createUploadthing();

export const ourFileRouter = {
  // « 32MB » : plus proche taille littérale englobant la limite produit (25 Mo,
  // vérifiée franchement par /api/files/upload — la porte reste la route).
  uploader: f({ blob: { maxFileSize: "32MB" } })
    .middleware(async () => {
      const auth = await requireAuth();
      if (!["PROPRIETAIRE", "ADMINISTRATEUR", "EMPLOYE"].includes(auth.role)) throw new Error("forbidden");
      return { organizationId: auth.organization.id, userId: auth.user.id };
    })
    .onUploadComplete(async ({ metadata, file }) => {
      const { logStep } = await import("@/lib/pipeline/ingest");
      await logStep({
        organizationId: metadata.organizationId,
        step: "DEPOT_DIRECT",
        result: "RECU",
        details: JSON.stringify({ key: file.key, userId: metadata.userId, size: file.size, type: file.type }),
      });
      // Aucun traitement documentaire ici : le client confirme via
      // /api/files/upload (JSON, ref utfs://) — le pipeline reste UNIQUE.
    }),
} satisfies FileRouter;

export type AppFileRouter = typeof ourFileRouter;
