const TRAILING_SLASHES = /\/+$/;

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function rawConfiguredBaseUrl(): string {
  const value = [process.env.APP_URL, process.env.PUBLIC_BASE_URL].find((v) => v && unquote(v)) ?? "";
  return unquote(value).replace(TRAILING_SLASHES, "");
}

export function hasConfiguredBaseUrl(): boolean {
  return Boolean(rawConfiguredBaseUrl());
}

export function parseHttpOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isLocalHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local");
}

function isLocalOrigin(origin: string): boolean {
  try {
    return isLocalHostname(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/**
 * Origine canonique configurée (APP_URL prioritaire, puis PUBLIC_BASE_URL),
 * ou "" si absente / invalide. En production, une origine locale
 * (localhost, 127.0.0.1) est traitée comme absente : elle ne doit jamais
 * fuir dans un lien e-mail, un webhook ou un redirect_uri.
 */
export function canonicalBaseUrl(): string {
  const raw = rawConfiguredBaseUrl();
  if (!raw) return "";
  const parsed = parseHttpOrigin(raw);
  if (!parsed) return "";
  if (process.env.NODE_ENV === "production" && isLocalOrigin(parsed)) return "";
  return parsed;
}

/**
 * Origine canonique exigée pour bâtir un lien absolu (e-mail, OAuth,
 * checkout). Lève une erreur explicite plutôt que d'émettre un lien
 * localhost ou relatif cassé en production.
 */
export function requireCanonicalBaseUrl(): string {
  const raw = rawConfiguredBaseUrl();
  if (!raw) throw new Error("app_url_requise_en_production");
  const parsed = parseHttpOrigin(raw);
  if (!parsed) throw new Error("app_url_invalide");
  if (process.env.NODE_ENV === "production" && isLocalOrigin(parsed)) {
    throw new Error("app_url_localhost_interdite_en_production");
  }
  return parsed;
}

/** URL de callback OAuth Drive : explicite si valide, sinon dérivée de l'origine canonique. */
export function driveRedirectUri(): string {
  const explicit = process.env.GOOGLE_REDIRECT_URI ? unquote(process.env.GOOGLE_REDIRECT_URI) : "";
  if (explicit) {
    try {
      const url = new URL(explicit);
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      if (process.env.NODE_ENV === "production" && isLocalHostname(url.hostname)) return "";
      return url.toString();
    } catch {
      return "";
    }
  }
  const base = canonicalBaseUrl();
  return base ? `${base}/api/integrations/drive/callback` : "";
}
