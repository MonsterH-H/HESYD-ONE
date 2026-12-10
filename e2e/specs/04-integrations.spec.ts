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

test("15 · intégrations : états réels NON_CONFIGURE, aucun succès simulé", async ({ page }) => {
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
