const TRAILING_SLASHES = /\/+$/;

/** Origine canonique de l'application : APP_URL prioritaire, puis PUBLIC_BASE_URL. */
export function canonicalBaseUrl(): string {
  return (process.env.APP_URL ?? process.env.PUBLIC_BASE_URL ?? "").replace(TRAILING_SLASHES, "");
}

/** URL de callback OAuth Drive, dérivée de l'origine canonique. */
export function driveRedirectUri(): string {
  const explicit = process.env.GOOGLE_REDIRECT_URI;
  if (explicit) return explicit;
  const base = canonicalBaseUrl();
  return base ? `${base}/api/integrations/drive/callback` : "";
}
