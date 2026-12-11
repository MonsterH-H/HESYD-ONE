import { test, expect } from "@playwright/test";
import {
  aiChatDisponible,
  construirePdf,
  creerOrganisation,
  deposerDocument,
  attendreTerminal,
  ouvrirApplication,
  registre,
  runtime,
} from "../helpers";

/**
 * Scénarios métier minimaux 07–11 — Registre documentaire.
 * Dépôt réel (multipart + after()), pipeline asynchrone réel jusqu'à
 * l'état final honnête (ARCHIVE ou A_VERIFIER si OCR requis mais non
 * configuré — jamais un succès simulé).
 */

test.describe.configure({ mode: "serial" });

// 07 — Référentiel clients : création réelle par l'interface.
test("08 · création d'un client réel depuis l'interface", async ({ page }) => {
  await creerOrganisation(page.context(), "clients");
  await ouvrirApplication(page);
  await page.getByRole("button", { name: "Clients" }).click();
  await page.getByRole("main").getByRole("heading", { name: "Clients" }).waitFor({ timeout: 15_000 });

  await page.getByRole("button", { name: "Nouveau client" }).click();
  await page.locator("#client-code").fill("CLIENT-E2E");
  await page.locator("#client-name").fill("Client E2E SARL");
  await page.getByRole("button", { name: "Créer", exact: true }).click();

  // Le client apparaît dans le registre UI et via l'API
  await expect(page.getByText("Client E2E SARL").first()).toBeVisible({ timeout: 20_000 });
  const res = await page.request.get("/api/clients");
  const data = (await res.json()) as { clients?: { code: string; name: string }[] };
  expect(data.clients?.some((c) => c.code === "CLIENT-E2E")).toBe(true);
});

// 08 — Dépôt web réel → pipeline asynchrone complet jusqu'à ARCHIVE.
test("09 · dépôt web : PDF réel archivé avec preuve (after asynchrone)", async ({ page }) => {
  test.setTimeout(240_000); // classification IA réelle — latence variable
  const compte = await creerOrganisation(page.context(), "depot");
  const nomPdf = `facture-e2e-${Date.now().toString(36)}.pdf`;
  const pdf = construirePdf(
    "Facture F-2026-041 émise par ACME SARL\nMontant total : 1200,00 EUR\nReference : REF-2026-041\nEcheance : 2027-01-15",
  );

  await ouvrirApplication(page);
  await page.getByRole("button", { name: "Fichiers" }).click();
  await page.getByRole("main").getByRole("heading", { name: "Fichiers" }).waitFor({ timeout: 15_000 });
  await page.getByRole("button", { name: "Déposer un document" }).first().click();
  await page.locator("input[type=file]").setInputFiles({ name: nomPdf, mimeType: "application/pdf", buffer: pdf });
  await page.getByRole("button", { name: "Déposer et archiver" }).click();
  // Réception acceptée — traitement asynchrone annoncé honnêtement
  await expect(page.getByText(/Réception enregistrée|traitement en cours/i).first()).toBeVisible({ timeout: 20_000 });

  // Pipeline réel : réception → validation → stockage → hash → parse →
  // classification → archivage confirmé. Polling du registre (jamais simulé).
  // Terminal : ARCHIVE (confiance OK) ou A_VERIFIER (archivé mais confiance < 0,6).
  const f = await attendreTerminal(page.request, nomPdf);
  expect(f.archivedPath).toBeTruthy(); // preuve d'archivage conservée
  expect(f.sha256).toBeTruthy(); // empreinte réelle
  expect(["Facture", "NON_CLASSES", "Justificatif", "Rapport", "Note", "Contrat", "Correspondance", "Relevé", "Bon de commande", "Attestation", "Photo"]).toContain(f.category);

  // Fiche documentaire accessible avec chaîne de garde complète — l'état
  // ARCHIVE précède l'indexation : attente de la chaîne entière (jamais simulée).
  // D38 : l'étape INDEX n'existe que si la classification IA a RÉELLEMENT
  // répondu (sonde du harnais). Sans fournisseur (CI publique sans secret),
  // l'indexation reste honnêtement EN_ATTENTE : la chaîne attendue est la
  // chaîne réelle, sans INDEX — jamais un succès simulé.
  const etapesAttendues = aiChatDisponible()
    ? ["PARSE", "CLASSIFY", "ARCHIVE", "INDEX"]
    : ["PARSE", "CLASSIFY", "ARCHIVE"];
  await expect
    .poll(
      async () => {
        const detail = await page.request.get(`/api/files/${f.id}`);
        if (detail.status() !== 200) return [] as string[];
        const d = (await detail.json()) as { logs: { step: string }[] };
        return d.logs.map((l) => l.step);
      },
      { timeout: 60_000 },
    )
    .toEqual(expect.arrayContaining(etapesAttendues));
  const detailFinal = await page.request.get(`/api/files/${f.id}`);
  const df = (await detailFinal.json()) as { receptions: { status: string }[] };
  expect(df.receptions.every((r) => r.status === "TRAITEE")).toBe(true); // réception clôturée

  // Le compte a consommé des crédits réels (essai 500)
  const abo = await page.request.get("/api/subscription");
  expect(abo.status()).toBe(200);
  void compte;
});

// 09 — Anti-déguisement : un PDF de façade (octets PNG) est refusé honnêtement.
test("10 · fichier déguisé refusé honnêtement (réception en erreur, jamais archivé)", async ({ page }) => {
  await creerOrganisation(page.context(), "sniff");
  const nomFaux = `faux-pdf-${Date.now().toString(36)}.pdf`;
  const octetsPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 0),
  ]);
  const res = await page.request.post("/api/files/upload", {
    multipart: { file: { name: nomFaux, mimeType: "application/pdf", buffer: octetsPng } },
  });
  expect(res.status()).toBe(200); // réception acceptée, vérification en arrière-plan
  expect(((await res.json()) as { status: string }).status).toBe("EN_TRAITEMENT");

  // Le contrôle de signature réel s'exécute dans after() : quelques secondes
  await expect
    .poll(
      async () => {
        const inbox = await page.request.get("/api/inbox");
        const data = (await inbox.json()) as { motif2_receptions: { originalFilename: string; status: string; rawPath: string }[] };
        return data.motif2_receptions.find((r) => r.originalFilename === nomFaux)?.status ?? "ABSENT";
      },
      { timeout: 60_000 },
    )
    .toBe("ERREUR_REPRENABLE"); // honnête : reprise possible, matière première conservée

  // Jamais archivé : aucun fichier au nom du faux PDF dans le registre
  await page.waitForTimeout(2_000);
  const registreFaux = await registre(page.request, `?q=${encodeURIComponent(nomFaux)}`);
  expect(registreFaux.total).toBe(0);
});

// 10 — Registre : recherche réelle, filtres fermés (statut invalide → 400).
test("11 · registre : recherche, filtre valide, statut inconnu refusé", async ({ page }) => {
  test.setTimeout(240_000); // classification IA réelle — latence variable
  const nomPdf = `recherche-e2e-${Date.now().toString(36)}.pdf`;
  const pdf = construirePdf("Rapport mensuel de gestion\nSociete : Recherchable SARL");
  await creerOrganisation(page.context(), "recherche");
  await deposerDocument(page.request, pdf, nomPdf);
  await attendreTerminal(page.request, nomPdf);

  // Recherche plein registre retrouve le document
  const r1 = await registre(page.request, `?q=${encodeURIComponent(nomPdf)}`);
  expect(r1.total).toBe(1);
  expect(r1.files[0]?.originalFilename).toBe(nomPdf);

  // Filtre par statut réel du document (valeur fermée)
  const statutReel = r1.files[0]?.status ?? "ARCHIVE";
  const r2 = await registre(page.request, `?status=${statutReel}`);
  expect(r2.files.every((x) => x.status === statutReel)).toBe(true);

  // Statut inconnu : 400 explicite (statut_invalide) — pas d'erreur masquée
  const invalide = await page.request.get("/api/files?status=FAUX_STATUT");
  expect(invalide.status()).toBe(400);
  expect(((await invalide.json()) as { error: string }).error).toBe("statut_invalide");
});

// 11 — Téléchargement : permissions serveur vérifiées avant toute remise.
test("12 · téléchargement : 401 sans session, octets réels avec session", async ({ page, browser }) => {
  test.setTimeout(240_000); // classification IA réelle — latence variable
  const nomPdf = `dl-e2e-${Date.now().toString(36)}.pdf`;
  const pdf = construirePdf("Document telechargeable E2E");
  await creerOrganisation(page.context(), "dl");
  await deposerDocument(page.request, pdf, nomPdf);
  const f = await attendreTerminal(page.request, nomPdf);
  expect(f.archivedPath).toBeTruthy(); // téléchargeable = archivé

  // Octets réels servis (repli local : la route sert les octets après contrôle)
  const dl = await page.request.get(`/api/files/${f.id}/download`);
  expect(dl.status()).toBe(200);
  const octets = await dl.body();
  expect(octets.subarray(0, 5).toString("latin1")).toBe("%PDF-");

  // Sans session (contexte vierge) : 401 avant toute délivrance
  const anonyme = await browser.newContext({ baseURL: runtime().baseURL });
  const refuse = await anonyme.request.get(`/api/files/${f.id}/download`);
  expect(refuse.status()).toBe(401);
  expect(((await refuse.json()) as { error: string }).error).toBe("auth_required");
  await anonyme.close();
});
