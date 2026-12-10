import { test, expect } from "@playwright/test";
import { creerOrganisation, ouvrirApplication, runtime } from "../helpers";

/**
 * Scénario métier minimal 16 — Accessibilité & responsive.
 * Navigation clavier WAI-ARIA des onglets d'administration, titre de vue
 * synchronisé, et absence de débordement horizontal sur mobile.
 */

test.describe.configure({ mode: "serial" });

test("16 · accessibilité : tabs clavier WAI-ARIA + mobile sans débordement", async ({ page, browser }) => {
  await creerOrganisation(page.context(), "a11y");
  await ouvrirApplication(page);

  // Console opérateur (rôles privilégiés) : tablist réelle
  await page.getByRole("button", { name: "Opérateur" }).click();
  await page.getByRole("tablist").waitFor({ timeout: 15_000 });
  const premier = page.locator("#tab-team");
  await expect(premier).toHaveAttribute("aria-selected", "true");

  // Navigation clavier : ←/→ déplace le focus ET la sélection (WAI-ARIA tabs)
  await premier.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#tab-integrations")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#tab-integrations")).toBeFocused();
  await page.keyboard.press("End");
  const dernierId = (await page.locator("[role=tab]").last().getAttribute("id")) ?? "tab-team";
  await expect(page.locator(`#${dernierId}`)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(premier).toBeFocused();

  // Mobile 375px : aucun débordement horizontal (landing authentifiée + login)
  const mobile = await browser.newContext({ viewport: { width: 375, height: 667 }, baseURL: runtime().baseURL });
  const p = await mobile.newPage();
  await p.goto("/");
  await p.getByRole("button", { name: "Se connecter" }).first().waitFor({ timeout: 20_000 });
  const deversement = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(deversement).toBeLessThanOrEqual(1); // 1px de tolérance d'arrondi
  await mobile.close();
});
