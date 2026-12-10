// Destination d'archivage UNIQUE pour tout le produit (pipeline, correction, reprise).
//
// Décision D24 (mission Vercel 2026-12) — chaîne de destination :
// 1. UploadThing = stockage CENTRAL des octets (ACL privée, URL signées) dès
//    que UPLOADTHING_TOKEN est configuré. Référence « utfs://<fileKey> » persistée
//    dans Neon avec preuve API réelle.
// 2. Miroir Google Drive FACULTATIF : lorsque l'organisation a connecté SON
//    Drive (OAuth, dossier racine créé par le client), l'archive est AUSSI
//    écrite chez lui — la copie de conservation client est conservée (D7),
//    avec confirmation API + contrôle de taille. Le Drive n'est jamais la
//    destination unique tant qu'UploadThing est configuré.
// 3. Repli fs local : développement uniquement (HESYD_STORAGE=local assumé) ;
//    en production sans UploadThing ET sans Drive : erreur honnête
//    « stockage_non_configure » — jamais de repli silencieux.
//
// Toutes les voies d'archivage (ingest, correction, reprise) partagent cette
// fonction — aucune voie ne contourne la couche objet.

import { db } from "@/lib/db";
import { safeJsonParse } from "@/lib/helpers";
import { archiveDirKey, archivedName, type ArchiveTarget } from "@/lib/storage/local";
import { putObjectWithCollisionAvoidance } from "@/lib/storage/objects";
import { uploadThingConfigured } from "@/lib/storage/uploadthing";
import { driveEnsureFolder, driveUpload, refreshAccessToken } from "@/lib/storage/drive";

export type ArchiveDestinationResult = {
  destination: "UPLOADTHING" | "UPLOADTHING_ET_DRIVE" | "GOOGLE_DRIVE" | "STORAGE_LOCAL";
  storedFilename: string;
  archivedPath: string;
  proof: string;
  driveFileId: string | null;
};

/** Le client a-t-il connecté son Drive (OAuth réel, refresh token + dossier racine) ? */
async function connectedDriveConfig(organizationId: string): Promise<{ refreshTokenEnc: string; rootFolderId: string } | null> {
  const driveConn = await db.integrationConnection.findUnique({
    where: { organizationId_connector: { organizationId, connector: "GOOGLE_DRIVE" } },
  });
  if (driveConn?.status !== "CONNECTE") return null;
  const cfg = safeJsonParse<{ refreshTokenEnc?: string; rootFolderId?: string }>(driveConn.configJson, {});
  if (!cfg.refreshTokenEnc || !cfg.rootFolderId) return null;
  return { refreshTokenEnc: cfg.refreshTokenEnc, rootFolderId: cfg.rootFolderId };
}

/** Miroir Drive réel : arborescence client → groupe → catégorie → année → mois + confirmation API. */
async function mirrorToDrive(
  driveConfig: { refreshTokenEnc: string; rootFolderId: string },
  target: ArchiveTarget,
  originalFilename: string,
  mime: string,
  data: Buffer,
): Promise<{ driveFileId: string; proof: string }> {
  const token = await refreshAccessToken(driveConfig.refreshTokenEnc);
  const clientFolder = await driveEnsureFolder(token, `${target.clientCode} - ${target.clientName}`, driveConfig.rootFolderId);
  const groupFolder = await driveEnsureFolder(token, `${target.groupCode} - ${target.groupName}`, clientFolder);
  const categoryFolder = await driveEnsureFolder(token, target.category, groupFolder);
  const y = String(target.receivedAt.getFullYear());
  const m = String(target.receivedAt.getMonth() + 1).padStart(2, "0");
  const yearFolder = await driveEnsureFolder(token, y, categoryFolder);
  const monthFolder = await driveEnsureFolder(token, m, yearFolder);
  const upload = await driveUpload(token, originalFilename, mime, data, monthFolder);
  // Confirmation Drive réelle : relecture des métadonnées du fichier créé
  const verify = await fetch(`https://www.googleapis.com/drive/v3/files/${upload.fileId}?fields=id,name,size`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!verify.ok) throw new Error("drive_confirmation_ecouee");
  const meta = (await verify.json()) as { id: string; name: string; size?: string };
  if (meta.size && Number(meta.size) !== data.length) throw new Error("drive_taille_ecartee");
  return {
    driveFileId: upload.fileId,
    proof: `miroir Drive confirmé : fichier ${meta.id} dans le dossier du mois (${meta.size ?? "?"} octets)`,
  };
}

/** Archive la matière première vers la destination réellement configurée de l'organisation. */
export async function archiveToConfiguredDestination(
  organizationId: string,
  target: ArchiveTarget,
  originalFilename: string,
  mime: string,
  data: Buffer,
): Promise<ArchiveDestinationResult> {
  const driveConfig = await connectedDriveConfig(organizationId);

  // ——— 1. Stockage central UploadThing (production) ———
  if (uploadThingConfigured()) {
    const put = await putObjectWithCollisionAvoidance(archiveDirKey(target), archivedName(target, originalFilename), mime, data);
    let driveFileId: string | null = null;
    let proof = put.proof;
    if (driveConfig) {
      const mirror = await mirrorToDrive(driveConfig, target, originalFilename, mime, data);
      driveFileId = mirror.driveFileId;
      proof = `${put.proof} · ${mirror.proof}`;
    }
    return {
      destination: driveConfig ? "UPLOADTHING_ET_DRIVE" : "UPLOADTHING",
      storedFilename: put.storedFilename,
      archivedPath: put.ref,
      proof,
      driveFileId,
    };
  }

  // ——— 2. Drive seul (client connecté, UploadThing non configuré) : comportement
  // historique conservé — l'archive vit dans le Drive du CLIENT. ———
  if (driveConfig) {
    const mirror = await mirrorToDrive(driveConfig, target, originalFilename, mime, data);
    return {
      destination: "GOOGLE_DRIVE",
      storedFilename: archivedName(target, originalFilename),
      archivedPath: `drive://${driveConfig.rootFolderId}/${mirror.driveFileId}`,
      proof: mirror.proof,
      driveFileId: mirror.driveFileId,
    };
  }

  // ——— 3. Repli fs local : développement uniquement. putObject refuse en
  // production sans UploadThing (erreur honnête « stockage_non_configure »). ———
  const put = await putObjectWithCollisionAvoidance(archiveDirKey(target), archivedName(target, originalFilename), mime, data);
  return {
    destination: "STORAGE_LOCAL",
    storedFilename: put.storedFilename,
    archivedPath: put.ref,
    proof: put.proof,
    driveFileId: null,
  };
}

/**
 * Vérification d'existence d'un artefact archivé (reprise d'indexation) :
 * réelle pour toute référence objet (UploadThing : requête HTTP sur URL signée ;
 * local : fs.stat). Une référence drive:// a été confirmée par l'API Drive au
 * moment de l'archivage (preuve conservée en base) — l'existence n'est pas
 * re-interrogée ici, la reprise repart alors de la matière première conservée.
 */
export async function archivedArtifactExists(ref: string | null): Promise<boolean> {
  if (!ref) return false;
  if (ref.startsWith("drive://")) return true;
  const { objectRefExists } = await import("@/lib/storage/objects");
  return objectRefExists(ref);
}
