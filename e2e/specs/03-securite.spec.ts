import { test, expect } from "@playwright/test";
import { construirePdf, creerOrganisation, deposerDocument, attendreTerminal, runtime } from "../helpers";

/**
 * Scénarios métier minimaux 12–14 — Sécurité multi-organisation.
 * Isolation stricte, protection uniforme des routes, déclencheur Cron signé.
 */

test.describe.configure({ mode: "serial" });

// 12 — Isolation inter-organisations : le registre de A est invisible pour B.
test("12 · isolation inter-organisations (registre, fiche, téléchargement)", async ({ page, browser }) => {
  const nomPdf = `iso-e2e-${Date.now().toString(36)}.pdf`;
  const pdf = construirePdf("Document confidentiel de l'organisation A");

  // Organisation A dépose un document
  const ctxA = page.context();
  await creerOrganisation(ctxA, "orga");
  await deposerDocument(page.request, pdf, nomPdf);
  const f = await attendreTerminal(page.request, nomPdf);
  expect(f.archivedPath).toBeTruthy();

  // Organisation B (contexte vierge) : rien de A n'est visible ni accessible
  const ctxB = await browser.newContext({ baseURL: runtime().baseURL });
  const pageB = await ctxB.newPage();
  await creerOrganisation(ctxB, "orgb");

  const registreB = await ctxB.request.get("/api/files");
  const dataB = (await registreB.json()) as { files: { id: string }[]; total: number };
  expect(dataB.files.some((x) => x.id === f.id)).toBe(false);

  const ficheB = await ctxB.request.get(`/api/files/${f.id}`);
  expect(ficheB.status()).toBe(400);
  expect(((await ficheB.json()) as { error: string }).error).toBe("document_introuvable");

  const dlB = await ctxB.request.get(`/api/files/${f.id}/download`);
  expect(dlB.status()).toBe(400);
  expect(((await dlB.json()) as { error: string }).error).toBe("document_introuvable");

  // Le document de A reste parfaitement accessible pour A (aucune perte)
  const dlA = await page.request.get(`/api/files/${f.id}/download`);
  expect(dlA.status()).toBe(200);
  await ctxB.close();
});

// 13 — Protection uniforme : toutes les routes sensibles exigent la session.
test("13 · routes protégées : 401 auth_required sans session", async ({ browser }) => {
  const anon = await browser.newContext({ baseURL: runtime().baseURL });
  const api = anon.request;
  const routes: [string, string][] = [
    ["GET", "/api/dashboard"],
    ["GET", "/api/files"],
    ["GET", "/api/clients"],
    ["GET", "/api/notifications"],
    ["GET", "/api/subscription"],
    ["GET", "/api/integrations"],
    ["GET", "/api/audit"],
    ["GET", "/api/users"],
    ["GET", "/api/agent/chat"],
    ["POST", "/api/agent/chat"],
    ["POST", "/api/files/upload"],
    ["PATCH", "/api/profile"],
    ["POST", "/api/users"],
  ];
  for (const [methode, route] of routes) {
    const res = methode === "GET" ? await api.get(route) : await api.fetch(route, { method: methode });
    expect(res.status(), `${methode} ${route} → ${res.status()}`).toBe(401);
    expect(((await res.json()) as { error: string }).error, route).toBe("auth_required");
  }
  await anon.close();
});

// 14 — Déclencheur Cron signé : refus sans secret, exécution avec secret.
test("14 · cron signé : 403 sans Bearer, 200 avec secret temps constant", async ({ request }) => {
  const base = runtime().baseURL;

  // Sans autorisation
  const r1 = await request.get(`${base}/api/cron/tick`);
  expect(r1.status()).toBe(403);
  expect(((await r1.json()) as { error: string }).error).toBe("cron_non_autorise");

  // Secret erroné (même longueur — comparaison temps constant, refus)
  const r2 = await request.get(`${base}/api/cron/tick`, {
    headers: { Authorization: `Bearer ${"x".repeat(runtime().cronSecret.length)}` },
  });
  expect(r2.status()).toBe(403);

  // Secret correct : tick réel exécuté (reprise, essais, automatisations)
  const r3 = await request.get(`${base}/api/cron/tick`, {
    headers: { Authorization: `Bearer ${runtime().cronSecret}` },
  });
  expect(r3.status()).toBe(200);
  const body = (await r3.json()) as { ok: boolean; at: string };
  expect(body.ok).toBe(true);
  expect(body.at).toBeTruthy();
});
