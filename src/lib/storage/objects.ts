import path from "path";
import { existsSync, promises as fsp } from "fs";
import { sha256HexBuf, sanitizeFilename, withCollisionSuffix } from "@/lib/helpers";
import {
  uploadThingConfigured,
  utPutObject,
  utReadObject,
  utObjectExists,
  utSignedUrl,
  isUploadThingRef,
} from "@/lib/storage/uploadthing";

/**
 * Couche de stockage objet UNIFIÉE (décision D24 — mission Vercel 2026-12).
 *
 * Un seul contrat pour toutes les voies (réceptions brutes, archives, livrables,
 * attestations) avec DEUX backends :
 *
 * 1. UPLOADTHING (production) — ACL privée, URL signées à durée limitée,
 *    références préfixées « utfs://<fileKey> » persistées dans Neon.
 * 2. FICHIER LOCAL (développement uniquement) — sous storage/, références =
 *    chemins relatifs. Repli HONNÊTE : jamais utilisé en production sans
 *    configuration explicite (HESYD_STORAGE=local), car le système de fichiers
 *    Vercel n'est pas persistant.
 *
 * Les métadonnées métier (rattachement, catégorie, empreinte, preuve, journal)
 * vivent dans Neon — le stockage ne porte que les octets et le nom conservé.
 *
 * Compatibilité : les références historiques (chemins relatifs « storage/… »
 * des bases de développement) restent lisibles par readObjectRef.
 */

const LOCAL_ROOT = path.join(process.cwd(), "storage");

export type PutObjectResult = {
  ref: string;
  storedFilename: string;
  size: number;
  proof: string;
};

export function storageBackend(): "UPLOADTHING" | "LOCAL" {
  if (uploadThingConfigured()) return "UPLOADTHING";
  if (process.env.NODE_ENV === "production" && process.env.HESYD_STORAGE !== "local") {
    throw new Error("stockage_non_configure");
  }
  return "LOCAL";
}

export function storageBackendInfo(): { backend: "UPLOADTHING" | "LOCAL"; configured: boolean } {
  return uploadThingConfigured()
    ? { backend: "UPLOADTHING", configured: true }
    : { backend: "LOCAL", configured: false };
}

function localKeyToPath(key: string): string {
  const cleaned = key.replace(/^storage\//, "");
  const resolved = path.resolve(LOCAL_ROOT, cleaned);
  const rel = path.relative(LOCAL_ROOT, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("chemin_stockage_invalide");
  return resolved;
}

/** Écriture réelle d'octets — UploadThing si configuré, sinon stockage local de développement. */
export async function putObject(key: string, filename: string, mime: string, data: Buffer): Promise<PutObjectResult> {
  if (uploadThingConfigured()) {
    const safeName = sanitizeFilename(filename);
    const res = await utPutObject(safeName, mime, data);
    return { ref: res.ref, storedFilename: safeName, size: res.size, proof: res.proof };
  }
  if (process.env.NODE_ENV === "production" && process.env.HESYD_STORAGE !== "local") {
    throw new Error("stockage_non_configure");
  }
  // Repli développement : fs réel + confirmation stat + sha256 re-vérifié (preuve conservée).
  const full = localKeyToPath(key);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  const safeName = sanitizeFilename(filename);
  await fsp.writeFile(full, data);
  const stat = await fsp.stat(full);
  if (stat.size !== data.length) throw new Error("confirmation_taille_ecouee");
  if (sha256HexBuf(await fsp.readFile(full)) !== sha256HexBuf(data)) throw new Error("confirmation_sha256_ecouee");
  return {
    ref: path.relative(process.cwd(), full),
    storedFilename: safeName,
    size: stat.size,
    proof: `fs.stat confirmé : ${stat.size} octets · sha256 re-vérifié après écriture · ${path.relative(process.cwd(), full)} (repli développement)`,
  };
}

/** Nom unique en dev local (aucun écrasement) — clé inchangée côté UploadThing (fileKey unique). */
export async function putObjectWithCollisionAvoidance(
  dirKey: string,
  desiredName: string,
  mime: string,
  data: Buffer,
): Promise<PutObjectResult> {
  if (uploadThingConfigured()) return putObject(`${dirKey}/${desiredName}`, desiredName, mime, data);
  const dirPath = localKeyToPath(dirKey);
  await fsp.mkdir(dirPath, { recursive: true });
  const name = withCollisionSuffix(desiredName, (p) => existsSync(path.join(dirPath, p)));
  return putObject(`${dirKey}/${name}`, name, mime, data);
}

/** Lecture réelle des octets depuis la référence persistée (utfs:// ou chemin local historique). */
export async function readObjectRef(ref: string): Promise<Buffer> {
  if (isUploadThingRef(ref)) return utReadObject(ref);
  // Chemin local (ancien format « storage/… » relatif au cwd)
  const resolved = path.resolve(process.cwd(), ref);
  const rel = path.relative(LOCAL_ROOT, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("chemin_stockage_invalide");
  return fsp.readFile(resolved);
}

/** Preuve d'existence réelle de l'artefact (reprise, contrôles). */
export async function objectRefExists(ref: string): Promise<boolean> {
  if (isUploadThingRef(ref)) return utObjectExists(ref);
  try {
    const resolved = path.resolve(process.cwd(), ref);
    const rel = path.relative(LOCAL_ROOT, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
    const stat = await fsp.stat(resolved);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/** URL d'accès temporaire — réservée aux routes qui ont DÉJÀ vérifié les permissions. */
export async function signedUrlForRef(ref: string, expiresInSeconds = 900): Promise<string | null> {
  if (isUploadThingRef(ref)) return utSignedUrl(ref, expiresInSeconds);
  return null; // lecture locale : la route sert directement les octets
}

/** Suppression contrôlée (parcours audités uniquement). */
export async function deleteObjectRef(ref: string): Promise<void> {
  if (isUploadThingRef(ref)) {
    const { utDeleteObject } = await import("@/lib/storage/uploadthing");
    return utDeleteObject(ref);
  }
  const resolved = path.resolve(process.cwd(), ref);
  const rel = path.relative(LOCAL_ROOT, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("chemin_stockage_invalide");
  await fsp.unlink(resolved).catch(() => undefined);
}

/** Contrôle qualité réel : relecture après écriture (taille + intégrité des octets). */
export async function verifyObjectAfterWrite(ref: string, expectedSize: number): Promise<string> {
  const data = await readObjectRef(ref);
  if (data.length !== expectedSize || data.length === 0) throw new Error("controle_taille_ecoue");
  return `relecture confirmée : ${data.length} octets depuis ${isUploadThingRef(ref) ? "UploadThing (URL signée)" : "stockage local"} · sha256 ${sha256HexBuf(data).slice(0, 16)}…`;
}
