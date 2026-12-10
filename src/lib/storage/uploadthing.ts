import { UTApi } from "uploadthing/server";

/**
 * Connecteur de stockage documentaire — UploadThing (décision D24, mission Vercel 2026-12).
 *
 * Rôle : stockage CENTRAL des octets (réceptions brutes, archives, livrables,
 * attestations) avec ACL privée. Les métadonnées métier (rattachement, catégorie,
 * empreinte SHA-256, preuves, historique) restent DANS Neon — le stockage n'est
 * jamais la source unique de vérité (exigence mission §E).
 *
 * Accès aux documents : URL signée à durée limitée (generateSignedURL — signature
 * locale HMAC, aucune requête réseau), délivrée UNIQUEMENT après vérification
 * serveur des permissions par la route /api/files/[id]/download. Une URL
 * difficile à deviner n'est JAMAIS considérée comme une autorisation.
 *
 * Sans UPLOADTHING_TOKEN : connecteur NON configuré — aucune écriture
 * silencieuse ailleurs ; la chaîne applicative refuse honnêtement
 * (« stockage_non_configure ») en production.
 *
 * Prérequis tableau de bord UploadThing : ACL activée pour l'application
 * (docs.uploadthing.com/regions-and-acl) — sinon l'option acl est ignorée par
 * l'API et l'accès reste public par défaut.
 */

const UPLOADTHING_REF_PREFIX = "utfs://";

let cached: UTApi | null = null;

function utApi(): UTApi {
  if (!uploadThingConfigured()) throw new Error("stockage_non_configure");
  if (!cached) cached = new UTApi(); // lit UPLOADTHING_TOKEN depuis l'environnement
  return cached;
}

export function uploadThingConfigured(): boolean {
  return Boolean(process.env.UPLOADTHING_TOKEN);
}

export function isUploadThingRef(ref: string): boolean {
  return ref.startsWith(UPLOADTHING_REF_PREFIX);
}

export function fileKeyOfRef(ref: string): string {
  if (!isUploadThingRef(ref)) throw new Error("reference_stockage_invalide");
  return ref.slice(UPLOADTHING_REF_PREFIX.length);
}

export function refOfFileKey(fileKey: string): string {
  return `${UPLOADTHING_REF_PREFIX}${fileKey}`;
}

export type UtPutResult = {
  ref: string;
  fileKey: string;
  size: number;
  proof: string;
};

/**
 * Dépôt réel d'octets vers UploadThing (côté serveur) avec ACL privée.
 * Le nom conservé est le nom métier (chaîne de garde lisible dans le dashboard).
 */
export async function utPutObject(name: string, mime: string, data: Buffer, metadata: Record<string, unknown> = {}): Promise<UtPutResult> {
  const api = utApi();
  const file = new File([new Uint8Array(data)], name, { type: mime });
  const res = await api.uploadFiles(file, { acl: "private" });
  if (!res.data) {
    const message = res.error?.message ?? JSON.stringify(res.error ?? {}).slice(0, 200);
    throw new Error(`uploadthing_ecriture_echouee: ${message}`);
  }
  const { key, size } = res.data;
  void metadata; // les métadonnées métier vivent dans Neon ; rien de fiable côté stockage
  return {
    ref: refOfFileKey(key),
    fileKey: key,
    size: typeof size === "number" ? size : data.length,
    proof: `UploadThing API confirmé : fileKey ${key} · ${size ?? data.length} octets · ACL privée`,
  };
}

/** URL signée à durée limitée (signature locale — aucune requête réseau). */
export async function utSignedUrl(ref: string, expiresInSeconds = 900): Promise<string> {
  const api = utApi();
  const { ufsUrl } = await api.generateSignedURL(fileKeyOfRef(ref), { expiresIn: expiresInSeconds });
  if (!ufsUrl) throw new Error("url_signee_absente");
  return ufsUrl;
}

/** Preuve d'existence réelle : requête HTTP sur URL signée (octets 0..1). */
export async function utObjectExists(ref: string): Promise<boolean> {
  try {
    const url = await utSignedUrl(ref, 60);
    const res = await fetch(url, { method: "GET", headers: { Range: "bytes=0-0" } });
    return res.ok || res.status === 206;
  } catch {
    return false;
  }
}

/** Lecture réelle des octets (via URL signée) — utilisée par les traitements serveur. */
export async function utReadObject(ref: string): Promise<Buffer> {
  const url = await utSignedUrl(ref, 120);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`uploadthing_lecture_echouee_${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Suppression contrôlée (appelée uniquement par les parcours audités). */
export async function utDeleteObject(ref: string): Promise<void> {
  const api = utApi();
  const res = await api.deleteFiles(fileKeyOfRef(ref));
  if (!res.success) throw new Error("uploadthing_suppression_echouee");
}

/** Vérification de santé réelle pour l'état affiché aux administrateurs. */
export async function utHealth(): Promise<{ connected: boolean; detail: string }> {
  if (!uploadThingConfigured()) return { connected: false, detail: "UPLOADTHING_TOKEN absent" };
  try {
    await utApi().getUsageInfo();
    return { connected: true, detail: "API UploadThing jointe (usage lu)" };
  } catch (e) {
    return { connected: false, detail: e instanceof Error ? e.message.slice(0, 120) : "erreur inconnue" };
  }
}
