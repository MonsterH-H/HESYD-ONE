import { createHash, createHmac, timingSafeEqual, randomBytes } from "crypto";
import { promises as fs } from "fs";
import path from "path";

/**
 * Liens de téléchargement signés à expiration (CDC §7.6) — HMAC-SHA256 sur
 * (entité, id, organisation, expiration).
 *
 * Secret de signature — deux régimes honnêtes (D36, audit §21) :
 * 1. `LINK_SECRET` (production, Vercel, multi-instance) : la clé vient de
 *    l'environnement — identique sur toutes les instances, jamais écrite sur
 *    un FS qui est en lecture seule sur Vercel. Valeur acceptée : 64 hex
 *    (utilisée telle quelle) ou n'importe quelle chaîne (dérivée sha256 → 32 octets).
 * 2. Développement (sans LINK_SECRET) : fichier storage/.link-secret généré
 *    une fois — les liens restent valides entre deux redémarrages locaux.
 *    En production sans LINK_SECRET ni fichier lisible : erreur explicite
 *    `link_secret_non_configure` (jamais de secret éphémère silencieux :
 *    un lien signé par l'instance A serait invalidé par l'instance B).
 * Aucun secret en dur.
 */

const SECRET_PATH = path.join(process.cwd(), "storage", ".link-secret");
let cachedSecret: Buffer | null = null;

function secretFromEnv(): Buffer | null {
  const raw = process.env.LINK_SECRET;
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, "hex");
  // Chaîne arbitraire (mot de passe, jeton…) → clé stable de 32 octets.
  return createHash("sha256").update(trimmed).digest();
}

function fileSecretUsable(buf: Buffer): boolean {
  return buf.length === 32;
}

async function secret(): Promise<Buffer> {
  if (cachedSecret) return cachedSecret;
  const envSecret = secretFromEnv();
  if (envSecret) {
    cachedSecret = envSecret;
    return envSecret;
  }
  try {
    const fromFile = Buffer.from(await fs.readFile(SECRET_PATH, "utf8"), "hex");
    if (fileSecretUsable(fromFile)) {
      cachedSecret = fromFile;
      return fromFile;
    }
  } catch {
    // premier usage en développement : génération persistée ci-dessous
  }
  // Production sans LINK_SECRET : le FS Vercel est en lecture seule — écrire
  // échouerait (EACCES/EROFS) et un secret éphémère par instance invaliderait
  // les liens entre instances. Refus explicite plutôt qu'un comportement sourd.
  if (process.env.VERCEL || process.env.NODE_ENV === "production") {
    throw new Error("link_secret_non_configure");
  }
  const generated = randomBytes(32).toString("hex");
  await fs.mkdir(path.dirname(SECRET_PATH), { recursive: true });
  // Secret de signature : écrit avec permissions restreintes au propriétaire
  // (audit P1 — aucun fichier de secret lisible par groupe/autres).
  await fs.writeFile(SECRET_PATH, generated, { encoding: "utf8", mode: 0o600 });
  cachedSecret = Buffer.from(generated, "hex");
  return cachedSecret;
}

export type SignedLink = { exp: number; sig: string };

async function compute(entity: string, id: string, organizationId: string, exp: number): Promise<string> {
  const key = await secret();
  return createHmac("sha256", key).update(`${entity}|${id}|${organizationId}|${exp}`).digest("hex");
}

/** Signe un lien avec une durée de vie en millisecondes (défaut 24 h). */
export async function signLink(entity: string, id: string, organizationId: string, ttlMs = 24 * 3600 * 1000): Promise<SignedLink> {
  const exp = Date.now() + ttlMs;
  return { exp, sig: await compute(entity, id, organizationId, exp) };
}

export async function verifyLink(entity: string, id: string, organizationId: string, exp: number, sig: string): Promise<boolean> {
  if (!Number.isFinite(exp) || exp < Date.now() || typeof sig !== "string" || sig.length !== 64) return false;
  const expected = await compute(entity, id, organizationId, exp);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(sig, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
