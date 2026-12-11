import { readFileSync } from "fs";
import { randomUUID } from "crypto";
import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";

/**
 * Aides E2E HESYD ONE — manipulations RÉELLES uniquement (aucun état simulé) :
 * inscription via l'API publique, construction de vrais PDF, attente du
 * pipeline asynchrone réel (after() + Cron), réinitialisation des fenêtres
 * anti-abus persistées (le harnais teste le comportement, pas la limite).
 */

export type E2ERuntime = { baseURL: string; controlUrl: string; cronSecret: string; resendStubUrl: string; aiChatDisponible: boolean };

let cachedRuntime: E2ERuntime | null = null;

export function runtime(): E2ERuntime {
  if (!cachedRuntime) cachedRuntime = JSON.parse(readFileSync(".e2e/runtime.json", "utf8")) as E2ERuntime;
  return cachedRuntime;
}

/** D38 — vrai si le fournisseur IA a réellement répondu à la sonde du harnais. */
export function aiChatDisponible(): boolean {
  return runtime().aiChatDisponible === true;
}

/** Réinitialise les compteurs anti-abus persistés (RateLimitWindow / LoginAttempt). */
export async function resetAntiAbus(): Promise<void> {
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ datasourceUrl: runtime().controlUrl });
  await db.rateLimitWindow.deleteMany({});
  await db.loginAttempt.deleteMany({});
  await db.$disconnect();
}

export type CompteTest = {
  email: string;
  motDePasse: string;
  organisation: string;
};

let compteur = 0;

/**
 * E-mails transactionnels réellement émis par le serveur de production vers
 * le récepteur local (global-setup) — objet { to, subject, html, at }.
 */
type EmailEmis = { to: string; subject: string; html: string; at: string };

export function emailsEmis(): EmailEmis[] {
  return JSON.parse(readFileSync(".e2e/emails.json", "utf8")) as EmailEmis[];
}

/** Jeton de vérification extrait du DERNIER e-mail réellement envoyé à l'adresse. */
export function jetonVerification(email: string): string {
  const pour = emailsEmis().filter((e) => e.to === email);
  const dernier = pour[pour.length - 1];
  if (!dernier) throw new Error(`email_non_recu:${email}`);
  const m = dernier.html.match(/\/verification-email\?token=([0-9a-f]{64})/);
  if (!m) throw new Error(`jeton_absent:${email}`);
  return m[1];
}

/**
 * Organisation d'essai RÉELLE créée via l'API publique d'inscription, puis
 * parcours de vérification COMPLET tel que l'exige la politique d'accès
 * (mission auth 2026-12) : l'inscription ne pose aucune session ; le lien
 * à usage unique est extrait de l'e-mail réellement émis vers le récepteur
 * local ; la vérification est consommée par l'API publique ; la session
 * n'est établie qu'après une connexion légitime sur le compte vérifié.
 * (Mêmes garanties que le parcours UI : 14 jours, 500 crédits, client
 * « Général », dépôt direct.)
 */
export async function creerOrganisation(
  ctx: BrowserContext,
  prefixe = "e2e",
): Promise<CompteTest> {
  compteur += 1;
  const suffixe = `${Date.now().toString(36)}-${compteur}-${randomUUID().slice(0, 6)}`;
  const compte: CompteTest = {
    email: `${prefixe}-${suffixe}@hesyd-e2e.test`,
    motDePasse: "MotDePasseE2E-2026!",
    organisation: `Org E2E ${prefixe} ${suffixe}`,
  };
  await resetAntiAbus();
  const res = await ctx.request.post("/api/auth/register", {
    data: {
      name: `Opérateur ${prefixe}`,
      email: compte.email,
      password: compte.motDePasse,
      organizationName: compte.organisation,
    },
  });
  if (res.status() !== 200) {
    throw new Error(`inscription_echouee:${res.status()}:${await res.text()}`);
  }
  const corps = (await res.json()) as { emailVerification?: { required?: boolean } };
  if (corps.emailVerification?.required) {
    // Aucune session à ce stade (assertion de la politique d'accès) :
    // constatons-le honnêtement avant de compléter le parcours réel.
    const avant = await ctx.request.get("/api/auth/session");
    const etatAvant = (await avant.json()) as { authenticated?: boolean };
    if (etatAvant.authenticated === true) throw new Error("session_prematuree_apres_inscription");

    const token = jetonVerification(compte.email);
    const verif = await ctx.request.post("/api/auth/verify-email", { data: { token } });
    if (verif.status() !== 200) throw new Error(`verification_echouee:${verif.status()}:${await verif.text()}`);
  }
  const connexion = await ctx.request.post("/api/auth/login", {
    data: { email: compte.email, password: compte.motDePasse },
  });
  if (connexion.status() !== 200) {
    throw new Error(`connexion_echouee:${connexion.status()}:${await connexion.text()}`);
  }
  return compte;
}

/** PDF réel minimal (texte natif extractible par pdf-parse — pipeline réel). */
export function construirePdf(contenu: string, titre = "Document E2E"): Buffer {
  const escape = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = [
    `BT /F1 11 Tf 72 720 Td 16 TL`,
    ...contenu.split("\n").map((l) => `(${escape(l)}) Tj T*`),
    "ET",
  ].join("\n");
  const objects: string[] = [
    "",
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = `%PDF-1.4\n${escape(titre)}\n`;
  const offsets: number[] = [0];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(pdf, "latin1");
    pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

export type FichierRegistre = {
  id: string;
  originalFilename: string;
  status: string;
  category: string;
  sha256?: string;
  archivedPath?: string;
};

/** Lecture réelle du registre documentaire de l'organisation courante. */
export async function registre(api: APIRequestContext, filtre = ""): Promise<{ total: number; files: FichierRegistre[] }> {
  const res = await api.get(`/api/files${filtre}`);
  if (res.status() !== 200) throw new Error(`registre_echoue:${res.status()}:${await res.text()}`);
  return (await res.json()) as { total: number; files: FichierRegistre[] };
}

/** Dépôt réel d'un document par l'API de dépôt web (multipart, après()). */
export async function deposerDocument(
  api: APIRequestContext,
  pdf: Buffer,
  nom: string,
): Promise<{ status: string; async: boolean }> {
  const res = await api.post("/api/files/upload", {
    multipart: { file: { name: nom, mimeType: "application/pdf", buffer: pdf } },
  });
  if (res.status() !== 200) throw new Error(`depot_echoue:${res.status()}:${await res.text()}`);
  return (await res.json()) as { status: string; async: boolean };
}

/**
 * Attente de l'état terminal du pipeline asynchrone réel (after() / Cron).
 * États terminaux possibles d'un document réellement archivé :
 * - ARCHIVE : archivage confirmé, confiance de classification suffisante ;
 * - A_VERIFIER : archivé avec preuve mais signalé « À traiter » — confiance
 *   de classification < 0,6 (comportement produit réel, jamais simulé).
 * Le refus pur (parse échoué, fichier déguisé) ne crée jamais de fiche : il
 * vit dans les réceptions en erreur (voir /api/inbox motif2).
 */
export async function attendreTerminal(
  api: APIRequestContext,
  nom: string,
  timeoutMs = 120_000,
): Promise<FichierRegistre> {
  const deadline = Date.now() + timeoutMs;
  let dernier = "ABSENT";
  let dernierId: string | null = null;
  while (Date.now() < deadline) {
    const { files } = await registre(api, `?q=${encodeURIComponent(nom)}`);
    const f = files.find((x) => x.originalFilename === nom);
    if (f) {
      dernier = f.status;
      dernierId = f.id;
      if (f.status === "ARCHIVE" || f.status === "A_VERIFIER") return f;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  // Diagnostic honnête : journal réel du pipeline inclus dans l'échec
  let diagnostic = "";
  if (dernierId) {
    try {
      const res = await api.get(`/api/files/${dernierId}`);
      const d = (await res.json()) as { logs: { step: string; result: string; details: string }[]; receptions: { status: string }[] };
      diagnostic = ` journal=${d.logs.map((l) => `${l.step}:${l.result}:${(l.details ?? "").slice(0, 80)}`).join(" | ")} receptions=${d.receptions.map((r) => r.status).join(",")}`;
    } catch {
      diagnostic = " (fiche inaccessible)";
    }
  }
  throw new Error(`statut_non_atteint:${nom}:attendu=ARCHIVE|A_VERIFIER:obtenu=${dernier}${diagnostic}`);
}

/**
 * Ouvre l'application (SPA) et attend le shell authentifié, en refermant
 * l'assistant de mise en service s'il s'ouvre (parcours réel de la première
 * connexion). L'assistant peut s'ouvrir APRÈS le shell (données tableau de
 * bord) : la fermeture et la vérification de stabilité sont bouclées jusqu'à
 * un état durablement propre — aucun clic de scénario n'est masqué.
 */
export async function ouvrirApplication(page: Page): Promise<void> {
  await page.goto("/");
  await attendreShell(page);
}

/** Attente du shell authentifié SANS rechargement — après un envoi de formulaire. */
export async function attendreShell(page: Page): Promise<void> {
  const nav = page.getByRole("navigation", { name: "Navigation principale" });
  const dialogues = page.getByRole("dialog");
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    const navVisible = await nav.isVisible().catch(() => false);
    const nbDialogues = await dialogues.count().catch(() => 0);
    if (navVisible && nbDialogues === 0) {
      // Stabilité : aucune réouverture de l'assistant pendant 1,5 s
      await page.waitForTimeout(1500);
      if (navVisible && (await dialogues.count().catch(() => 0)) === 0) return;
    }
    if ((await dialogues.count().catch(() => 0)) > 0) {
      const fermer = dialogues.getByRole("button", { name: "Fermer" });
      if ((await fermer.count().catch(() => 0)) > 0) {
        await fermer.first().click({ timeout: 5_000 }).catch(() => undefined);
      } else {
        await page.keyboard.press("Escape").catch(() => undefined);
      }
      await page.waitForTimeout(400); // animation de sortie de Sheet
    } else {
      await page.waitForTimeout(300);
    }
  }
  throw new Error("application_non_ouverte");
}
