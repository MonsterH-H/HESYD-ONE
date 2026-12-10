import { defineConfig } from "@playwright/test";

/**
 * HESYD ONE — Configuration des tests E2E navigateur (Playwright).
 *
 * Prérequis : build de production (`bun run build`) — le serveur standalone
 * `.next/standalone/server.js` est démarré par e2e/global-setup.ts contre une
 * base PostgreSQL locale dédiée (embedded par défaut, ou E2E_DATABASE_URL
 * fournie — ex. service conteneur en CI).
 *
 * Exécution locale : `bun run test:e2e` (build + suite).
 * Éditeurs / itération : `bunx playwright test --ui`.
 *
 * workers: 1 — les scénarios partagent l'IP locale 127.0.0.1 : les fenêtres
 * anti-abus persistées (RateLimitWindow) sont volontairement réinitialisées
 * entre scénarios (voir e2e/helpers.ts) ; l'exécution séquentielle garantit
 * des états de verrouillage déterministes (LoginAttempt).
 */
const port = Number(process.env.E2E_PORT ?? 3100);
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e/specs",
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL,
    locale: "fr-FR",
    timezoneId: "Africa/Casablanca",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  outputDir: "./e2e/results",
});
