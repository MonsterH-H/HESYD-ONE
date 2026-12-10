import { test, expect } from "@playwright/test";
import { attendreShell, creerOrganisation, ouvrirApplication, resetAntiAbus, type CompteTest } from "../helpers";

/**
 * Scénarios métier minimaux 01–06 — Identité & accès.
 * Chaque parcours est RÉEL : formulaires, API publiques, sessions cookie,
 * verrouillage progressif persisté.
 */

test.describe.configure({ mode: "serial" });

let compteScenario2: CompteTest | null = null;

// 01 — Landing publique : le visiteur comprend l'offre, aucune erreur console.
test("01 · landing publique lisible et sans erreur console", async ({ page }) => {
  const erreurs: string[] = [];
  page.on("pageerror", (e) => erreurs.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") erreurs.push(m.text());
  });
  await page.goto("/");
  await expect(page.getByText("Vos documents reçus, classés, archivés — avec preuve.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Commencer l'essai de 14 jours" }).first()).toBeVisible();
  await expect(page).toHaveTitle(/HESYD ONE/i);
  expect(erreurs, `erreurs console: ${erreurs.join(" | ")}`).toEqual([]);
});

// 02 — Inscription réelle : organisation d'essai, session, référentiel de départ.
test("02 · inscription crée l'organisation d'essai et le référentiel de départ", async ({ page }) => {
  await resetAntiAbus();
  compteScenario2 = {
    email: `inscription-${Date.now().toString(36)}@hesyd-e2e.test`,
    motDePasse: "MotDePasseE2E-2026!",
    organisation: "Org E2E Inscription",
  };
  await page.goto("/");
  await page.getByRole("button", { name: "Commencer l'essai de 14 jours" }).first().click();
  await page.getByLabel("Nom de l'organisation").fill(compteScenario2.organisation);
  await page.getByLabel("Votre nom").fill("Opérateur E2E");
  await page.getByLabel("Adresse e-mail", { exact: false }).first().fill(compteScenario2.email);
  await page.locator("#auth-password").fill(compteScenario2.motDePasse);
  await page.getByRole("button", { name: "Créer et démarrer l'essai" }).click();

  // Shell authentifié (assistant de mise en service refermé — parcours réel),
  // SANS rechargement : la requête d'inscription doit se terminer
  await attendreShell(page);
  await expect(page.getByRole("button", { name: "Vue d'ensemble" })).toBeVisible();

  // Essai réel : 500 crédits visibles
  await expect(page.getByText(/500/).first()).toBeVisible();

  // Référentiel de départ réel : client « Général » (code GENERAL)
  const clients = await page.request.get("/api/clients");
  expect(clients.status()).toBe(200);
  const data = (await clients.json()) as { clients?: { code: string; name: string }[] };
  expect(data.clients?.some((c) => c.code === "GENERAL" && c.name === "Général")).toBe(true);
});

// 03 — Email déjà utilisé : refus honnête, aucune seconde organisation.
test("03 · email déjà utilisé : refus honnête", async ({ page }) => {
  expect(compteScenario2).not.toBeNull();
  await resetAntiAbus();
  await page.goto("/");
  await page.getByRole("button", { name: "Commencer l'essai de 14 jours" }).first().click();
  await page.getByLabel("Nom de l'organisation").fill("Org Doublon Interdit");
  await page.getByLabel("Votre nom").fill("Doublon");
  await page.getByLabel("Adresse e-mail", { exact: false }).first().fill(compteScenario2!.email);
  await page.locator("#auth-password").fill("AutreMotDePasse-2026!");
  await page.getByRole("button", { name: "Créer et démarrer l'essai" }).click();
  await expect(page.getByText(/Création impossible/).first()).toBeVisible({ timeout: 20_000 });
  // Pas de session ouverte derrière un refus
  const session = await page.request.get("/api/auth/session");
  expect([200, 401]).toContain(session.status());
  if (session.status() === 200) {
    expect(((await session.json()) as { user?: unknown }).user).toBeUndefined();
  }
});

// 04 — Déconnexion puis reconnexion : session réellement close et restorable.
test("04 · déconnexion puis connexion restaure la session", async ({ page }) => {
  const compte = await creerOrganisation(page.context(), "relog");
  await ouvrirApplication(page);
  await page.getByRole("button", { name: "Se déconnecter" }).first().click();
  // Retour au landing public (CTA secondaire « Se connecter »)
  await expect(page.getByRole("button", { name: "Se connecter" }).first()).toBeVisible({ timeout: 20_000 });

  // Connexion par le formulaire
  await page.getByRole("button", { name: "Se connecter" }).first().click();
  await page.locator("#auth-email").fill(compte.email);
  await page.locator("#auth-password").fill(compte.motDePasse);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await attendreShell(page);
  await expect(page.getByRole("button", { name: "Vue d'ensemble" })).toBeVisible();
});

// 05 — Mauvais mot de passe : réponse générique, aucune session, écran maintenu.
test("05 · mauvais mot de passe : refus générique sans session", async ({ page }) => {
  const compte = await creerOrganisation(page.context(), "badpass");
  // (la session créée par l'inscription est ignorée : on se déconnecte via API)
  await page.request.post("/api/auth/logout");

  await page.goto("/");
  await page.getByRole("button", { name: "Se connecter" }).first().click();
  await page.locator("#auth-email").fill(compte.email);
  await page.locator("#auth-password").fill("MauvaisMotDePasse!");
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();

  await expect(page.getByText("Identifiants invalides", { exact: true })).toBeVisible({ timeout: 20_000 });
  // Toujours sur l'écran public — la navigation principale n'apparaît jamais
  await expect(page.getByRole("navigation", { name: "Navigation principale" })).toHaveCount(0);
  // Sonde de session publique : aucune session ouverte
  const session = await page.request.get("/api/auth/session");
  expect(session.status()).toBe(200);
  expect(((await session.json()) as { authenticated: boolean }).authenticated).toBe(false);
});

// 06 — Verrouillage progressif réel : 5 échecs → 429 explicite (persisté en base).
test("06 · verrouillage après échecs répétés (429 trop_de_tentatives)", async ({ page }) => {
  const compte = await creerOrganisation(page.context(), "lockout");
  const api = page.request;
  for (let i = 0; i < 5; i++) {
    const res = await api.post("/api/auth/login", {
      data: { email: compte.email, password: "FauxMotDePasse!" },
    });
    expect(res.status()).toBe(400); // identifiants_invalides — réponse générique
    expect(((await res.json()) as { error: string }).error).toBe("identifiants_invalides");
  }
  const sixieme = await api.post("/api/auth/login", {
    data: { email: compte.email, password: "FauxMotDePasse!" },
  });
  expect(sixieme.status()).toBe(429);
  const body = (await sixieme.json()) as { error: string; retryAfterSeconds: number };
  expect(body.error).toBe("trop_de_tentatives");
  expect(body.retryAfterSeconds).toBeGreaterThan(0);
});
