// Nommage métier des archives (CDC §11.7) : la chaîne de garde lisible.
//
// Le stockage des OCTETS est délégué à la couche objet unifiée
// (src/lib/storage/objects.ts — UploadThing en production, fs local en dev,
// décision D24). Ce module ne construit QUE le nom d'archive métier —
// identique sur tous les backends pour que le dashboard du stockage reste
// exploitable par un opérateur.

import { sanitizeFilename } from "@/lib/helpers";

export type ArchiveTarget = {
  orgSlug: string;
  clientCode: string;
  clientName: string;
  groupCode: string;
  groupName: string;
  category: string;
  receivedAt: Date;
};

/** Clé de rangement normalisée (sans extension) : org/client/groupe/catégorie/année/mois. */
export function archiveDirKey(target: ArchiveTarget): string {
  const year = String(target.receivedAt.getFullYear());
  const month = String(target.receivedAt.getMonth() + 1).padStart(2, "0");
  return [
    "archives",
    sanitizeSegment(target.orgSlug),
    `${sanitizeSegment(target.clientCode)} - ${sanitizeSegment(target.clientName)}`,
    `${sanitizeSegment(target.groupCode)} - ${sanitizeSegment(target.groupName)}`,
    sanitizeSegment(target.category),
    year,
    month,
  ].join("/");
}

/** Nom d'archive horodaté : client_groupe_date_heure_nom-original (assaini, tronqué 180). */
export function archivedName(target: ArchiveTarget, originalFilename: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = target.receivedAt;
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  // Le nom original est assaini AVANT composition (audit P0 — path traversal) ;
  // troncature finale à 180 caractères en conservant l'extension.
  const safeOriginal = sanitizeFilename(originalFilename);
  const dot = safeOriginal.lastIndexOf(".");
  const ext = dot > 0 && dot < safeOriginal.length - 1 ? safeOriginal.slice(dot) : "";
  const stem = ext ? safeOriginal.slice(0, dot) : safeOriginal;
  const composed = `${target.clientCode}_${target.groupCode}_${stamp}_${stem}`.replace(/[\/\\:*?"<>|\x00-\x1f\x7f]/g, "_");
  return `${composed.slice(0, 180 - ext.length)}${ext}`;
}

function sanitizeSegment(segment: string): string {
  const cleaned = segment
    .normalize("NFC")
    .replace(/[\/\\:*?"<>|\x00-\x1f\x7f]/g, "_")
    .replace(/\.\./g, "_") // aucun segment ne peut désigner un parent
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "sans_nom";
}
