import { test, expect } from "@playwright/test";
import { creerOrganisation, ouvrirApplication } from "../helpers";

/**
 * Scénario métier minimal 15 — Intégrations : états honnêtes.
 * Aucun identifiant externe n'est fourni à l'environnement de test : les
 * connecteurs externes doivent déclarer NON_CONFIGURE partout — jamais un
 * état « connecté » inventé. Le repli local de stockage (dev assumé, D24)
 * est lui explicitement CONNECTE.
 */

test.describe.configure({ mode: "serial" });

test("16 · intégrations : états réels NON_CONFIGURE, aucun succès simulé", async ({ page }) => {
  await creerOrganisation(page.context(), "integrations");

  // Contrat API réel : connecteurs par organisation + états d'environnement
  const res = await page.request.get("/api/integrations");
  expect(res.status()).toBe(200);
  const data = (await res.json()) as {
    connections: { connector: string; status: string }[];
    env: Record<string, boolean>;
  };
  expect(data.connections.length).toBeGreaterThan(0);
  for (const c of data.connections) {
    if (c.connector === "STORAGE_LOCAL") {
      // Repli développement assumé et étiqueté (D24) — c'est un état réel
      expect(c.status, "le repli local de dev doit être explicitement CONNECTE").toBe("CONNECTE");
    } else {
      // Aucun identifiant externe : état honnête, aucune promotion sans preuve
      expect(c.status, `connecteur ${c.connector} ne doit jamais se dire prêt sans identifiants`).toBe("NON_CONFIGURE");
    }
  }
  // Dépôt direct (D41) : sans UPLOADTHING_TOKEN, le routeur refuse honnêtement
  // (503 stockage_non_configure) — aucune présignature simulée. Le client
  // retombe alors sur le multipart (dev/E2E, stockage local explicite).
  const ut = await page.request.post("/api/uploadthing");
  expect(ut.status()).toBe(503);
  expect(((await ut.json()) as { error?: string }).error).toBe("stockage_non_configure");
  // La sonde de mode de dépôt est cohérente avec cette réalité (multipart).
  const sondeDepot = await page.request.get("/api/files/upload");
  expect(sondeDepot.status()).toBe(200);
  expect(((await sondeDepot.json()) as { depotDirect?: boolean }).depotDirect).toBe(false);

  // États d'environnement cohérents : aucun secret de test n'est fourni
  expect(data.env.GOOGLE_DRIVE).toBe(false);
  expect(data.env.WHATSAPP_CLOUD).toBe(false);
  expect(data.env.POLAR).toBe(false);
  expect(data.env.N8N).toBe(false);
  expect(data.env.UPLOADTHING).toBe(false);

  // Interface : console opérateur → onglet Intégrations expose le même état honnête
  await ouvrirApplication(page);
  await page.getByRole("button", { name: "Opérateur" }).click(); // bascule d'espace (rôles privilégiés)
  await page.getByRole("tablist").waitFor({ timeout: 15_000 });
  await page.locator("#tab-integrations").click();
  await page.locator("#panel-integrations").waitFor({ timeout: 15_000 });
  await expect(page.locator("#panel-integrations")).toContainText("Google Drive");
  await expect(page.locator("#panel-integrations")).toContainText("Identifiants requis");
  // Aucun faux état « Connecté » n'est affiché pour les connecteurs externes
  const connecte = await page.locator("#panel-integrations").getByText("Connecté", { exact: true }).count();
  expect(connecte).toBe(0);
});
