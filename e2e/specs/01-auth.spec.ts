import { test, expect } from "@playwright/test";
import { attendreShell, creerOrganisation, emailsEmis, jetonVerification, ouvrirApplication, resetAntiAbus, type CompteTest } from "../helpers";

/**
 * Scénarios métier minimaux 01–07 — Identité & accès.
 * Chaque parcours est RÉEL : formulaires, API publiques, sessions cookie,
 * verrouillage progressif persisté, vérification d'adresse e-mail exigée
 * (mission auth 2026-12 — e-mails réellement émis vers le récepteur local).
 */

test.describe.configure({ mode: "serial" });

let compteScenario2: CompteTest | null = null;
let tokenScenario2: string | null = null;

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

// 02 — Inscription réelle : AUCUN accès avant vérification, puis accès complet.
test("02 · inscription : aucun accès tant que l'e-mail n'est pas vérifié, puis parcours complet", async ({ page }) => {
  await resetAntiAbus();
  compteScenario2 = {
    email: `inscription-${Date.now().toString(36)}@hesyd-e2e.test`,
    motDePasse: "MotDePasseE2E-2026!",
    organisation: "Org E2E Inscription",
  };

  // 02a — Formulaire d'inscription réel
  await page.goto("/");
  await page.getByRole("button", { name: "Commencer l'essai de 14 jours" }).first().click();
  await page.getByLabel("Nom de l'organisation").fill(compteScenario2.organisation);
  await page.getByLabel("Votre nom").fill("Opérateur E2E");
  await page.getByLabel("Adresse e-mail", { exact: false }).first().fill(compteScenario2.email);
  await page.locator("#auth-password").fill(compteScenario2.motDePasse);
  await page.getByRole("button", { name: "Créer et démarrer l'essai" }).click();

  // 02b — Écran de confirmation dédié : le shell n'apparaît JAMAIS avant le lien
  await expect(page.getByRole("heading", { name: "Vérifiez votre adresse e-mail" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/un lien à usage unique/i)).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Navigation principale" })).toHaveCount(0);

  // 02c — Sonde de session publique : aucune session posée à l'inscription
  const sessionApresInscription = await page.request.get("/api/auth/session");
  const etatInscription = (await sessionApresInscription.json()) as { authenticated?: boolean };
  expect(etatInscription.authenticated).toBe(false);

  // 02d — E-mail de vérification réellement émis vers l'adresse, avec un
  //       lien bâti sur l'origine canonique (jamais une origine locale)
  const emailEmis = emailsEmis().find((e) => e.to === compteScenario2!.email && e.html.includes("/verification-email?token="));
  expect(emailEmis).toBeTruthy();
  expect(emailEmis!.html).toContain("https://hesyd-e2e.test/verification-email?token=");
  tokenScenario2 = jetonVerification(compteScenario2!.email);
  expect(tokenScenario2).toMatch(/^[0-9a-f]{64}$/);

  // 02e — Connexion refusée tant que l'adresse n'est pas vérifiée
  await page.getByRole("button", { name: "Retour à la connexion" }).click();
  await page.locator("#auth-email").fill(compteScenario2.email);
  await page.locator("#auth-password").fill(compteScenario2.motDePasse);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Adresse e-mail non vérifiée" })).toBeVisible({ timeout: 20_000 });
  const sessionBloquee = await page.request.get("/api/auth/session");
  const etatBloque = (await sessionBloquee.json()) as { authenticated?: boolean };
  expect(etatBloque.authenticated).toBe(false);

  // 02f — Ouverture du lien à usage unique : vérification réelle
  //       (navigation par chemin relatif sur le serveur de test local —
  //       le lien de l'e-mail pointe l'origine canonique, comme en production)
  await page.goto(`/verification-email?token=${tokenScenario2}`);
  await expect(page.getByText("Adresse e-mail vérifiée")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Aller à la connexion" })).toBeVisible();

  // 02g — Connexion : l'e-mail est pré-rempli, la session s'ouvre enfin
  await page.getByRole("button", { name: "Aller à la connexion" }).click();
  await expect(page.locator("#auth-email")).toHaveValue(compteScenario2.email);
  await page.locator("#auth-password").fill(compteScenario2.motDePasse);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await attendreShell(page);
  await expect(page.getByRole("button", { name: "Vue d'ensemble" })).toBeVisible();

  // 02h — Essai réel : 500 crédits visibles
  await expect(page.getByText(/500/).first()).toBeVisible();

  // 02i — Référentiel de départ réel : client « Général » (code GENERAL)
  const clients = await page.request.get("/api/clients");
  expect(clients.status()).toBe(200);
  const data = (await clients.json()) as { clients?: { code: string; name: string }[] };
  expect(data.clients?.some((c) => c.code === "GENERAL" && c.name === "Général")).toBe(true);
});

// 03 — Jeton de vérification à usage unique : la réutilisation est refusée.
test("03 · lien de vérification à usage unique : réutilisation refusée", async ({ page }) => {
  expect(tokenScenario2).not.toBeNull();
  // Le jeton du scénario 02 a été consommé : une seconde visite est refusée.
  await page.goto(`/verification-email?token=${tokenScenario2}`);
  await expect(page.getByText(/invalide, expiré ou déjà utilisé/i)).toBeVisible({ timeout: 20_000 });
  const res = await page.request.post("/api/auth/verify-email", { data: { token: tokenScenario2 } });
  expect(res.status()).toBe(400);
  expect(((await res.json()) as { error: string }).error).toBe("lien_invalide_ou_expire");
});

// 04 — Email déjà utilisé : refus honnête, aucune seconde organisation.
test("04 · email déjà utilisé : refus honnête", async ({ page }) => {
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

// 05 — Déconnexion puis reconnexion : session réellement close et restorable.
test("05 · déconnexion puis connexion restaure la session", async ({ page }) => {
  const compte = await creerOrganisation(page.context(), "relog");
  await ouvrirApplication(page);
  await page.getByRole("button", { name: "Se déconnecter" }).first().click();
  // Retour au landing public (CTA secondaire « Se connecter »)
  await expect(page.getByRole("button", { name: "Se connecter" }).first()).toBeVisible({ timeout: 20_000 });

  // Connexion par le formulaire (compte vérifié par le helper — accès direct)
  await page.getByRole("button", { name: "Se connecter" }).first().click();
  await page.locator("#auth-email").fill(compte.email);
  await page.locator("#auth-password").fill(compte.motDePasse);
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
  await attendreShell(page);
  await expect(page.getByRole("button", { name: "Vue d'ensemble" })).toBeVisible();
});

// 06 — Mauvais mot de passe : réponse générique, aucune session, écran maintenu.
test("06 · mauvais mot de passe : refus générique sans session", async ({ page }) => {
  const compte = await creerOrganisation(page.context(), "badpass");
  // La session établie par le helper est ignorée : déconnexion via l'API.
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

// 07 — Verrouillage progressif réel : 5 échecs → 429 explicite (persisté en base).
test("07 · verrouillage après échecs répétés (429 trop_de_tentatives)", async ({ page }) => {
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
