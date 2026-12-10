import { stopServerAndDb } from "./global-setup";

/** Teardown global : arrêt propre du serveur de production et du PostgreSQL de test. */
export default async function globalTeardown() {
  await stopServerAndDb();
}
