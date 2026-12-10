import { db } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { handle } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { readObjectRef, signedUrlForRef } from "@/lib/storage/objects";
import { isUploadThingRef } from "@/lib/storage/uploadthing";
import { safeJsonParse } from "@/lib/helpers";

export const dynamic = "force-dynamic";

/**
 * Téléchargement d'un document archivé — permissions vérifiées côté serveur
 * AVANT toute délivrance d'accès (mission §5 : une URL de stockage n'est
 * JAMAIS une autorisation).
 *
 * 1. Session + appartenance à l'organisation du document (isolation stricte).
 * 2. UploadThing (référence utfs://) : redirection 302 vers une URL signée à
 *    durée limitée (15 min, signature HMAC locale) — délivrée seulement après
 *    les vérifications ci-dessus.
 * 3. Stockage local (repli dev) : octets servis directement (jamais de chemin
 *    vers le disque exposé).
 * 4. Miroir Drive (drive://) : lecture via le token de l'ORGANISATION.
 * Chaque remise est inscrite au journal d'audit.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    const { id } = await ctx.params;
    const file = await db.file.findFirst({
      where: { id, organizationId: auth.organization.id },
      select: { id: true, originalFilename: true, mimeType: true, status: true, archivedPath: true, driveFileId: true },
    });
    if (!file) throw new Error("document_introuvable");
    if (!file.archivedPath) throw new Error("document_non_archive");

    // ——— UploadThing : URL signée à durée limitée (permissions déjà vérifiées) ———
    if (isUploadThingRef(file.archivedPath)) {
      const url = await signedUrlForRef(file.archivedPath, 900);
      if (!url) throw new Error("url_signee_indisponible");
      await logAudit({
        organizationId: auth.organization.id,
        userId: auth.user.id,
        action: "DOCUMENT_TELECHARGE",
        entityType: "File",
        entityId: file.id,
        after: { via: "UPLOADTHING_URL_SIGNEE", expiresInSec: 900 },
      });
      return Response.redirect(url, 302);
    }

    // ——— Miroir Drive : lecture par le token de l'organisation ———
    if (file.archivedPath.startsWith("drive://")) {
      if (!file.driveFileId) throw new Error("document_non_archive");
      const conn = await db.integrationConnection.findUnique({
        where: { organizationId_connector: { organizationId: auth.organization.id, connector: "GOOGLE_DRIVE" } },
      });
      const config = safeJsonParse<{ refreshTokenEnc?: string }>(conn?.configJson, {});
      if (!config.refreshTokenEnc) throw new Error("drive_deconnecte");
      const { refreshAccessToken } = await import("@/lib/storage/drive");
      const token = await refreshAccessToken(config.refreshTokenEnc);
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${file.driveFileId}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`drive_lecture_echouee_${res.status}`);
      await logAudit({
        organizationId: auth.organization.id,
        userId: auth.user.id,
        action: "DOCUMENT_TELECHARGE",
        entityType: "File",
        entityId: file.id,
        after: { via: "GOOGLE_DRIVE" },
      });
      return new Response(Buffer.from(await res.arrayBuffer()), {
        headers: {
          "Content-Type": file.mimeType || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${encodeURIComponent(file.originalFilename)}"`,
        },
      });
    }

    // ——— Repli local dev : octets servis par le serveur ———
    const data = await readObjectRef(file.archivedPath);
    await logAudit({
      organizationId: auth.organization.id,
      userId: auth.user.id,
      action: "DOCUMENT_TELECHARGE",
      entityType: "File",
      entityId: file.id,
      after: { via: "STOCKAGE_LOCAL" },
    });
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": file.mimeType || "application/octet-stream",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(file.originalFilename)}"`,
      },
    });
  });
}
