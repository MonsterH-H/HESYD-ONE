import { describe, expect, it } from "vitest";
import { signLink, verifyLink } from "@/lib/signed-links";

/**
 * Liens signés HMAC : signature, expiration, intégrité, séparation de domaines.
 * Le secret local est persisté sous storage/.link-secret (ignoré par git) —
 * aucune base de données n'est nécessaire.
 */

const E = { entity: "deliverable", id: "test123", organizationId: "org456" } as const;

describe("Liens signés (HMAC-SHA256, temps constant)", () => {
  it("signe puis vérifie un lien valide", async () => {
    const link = await signLink(E.entity, E.id, E.organizationId, 3600_000);
    expect(await verifyLink(E.entity, E.id, E.organizationId, link.exp, link.sig)).toBe(true);
  });

  it("refuse un lien expiré", async () => {
    const link = await signLink(E.entity, E.id, E.organizationId, -1000);
    expect(await verifyLink(E.entity, E.id, E.organizationId, link.exp, link.sig)).toBe(false);
  });

  it("refuse une signature falsifiée (temps constant)", async () => {
    const link = await signLink(E.entity, E.id, E.organizationId, 3600_000);
    expect(await verifyLink(E.entity, E.id, E.organizationId, link.exp, "0".repeat(64))).toBe(false);
  });

  it("refuse un lien d'une autre entité / organisation (séparation stricte)", async () => {
    const link = await signLink(E.entity, E.id, E.organizationId, 3600_000);
    expect(await verifyLink("invoice", E.id, E.organizationId, link.exp, link.sig)).toBe(false);
    expect(await verifyLink(E.entity, E.id, "autre-org", link.exp, link.sig)).toBe(false);
  });

  it("refuse une signature de longueur invalide", async () => {
    expect(await verifyLink(E.entity, E.id, E.organizationId, Date.now() + 1000, "court")).toBe(false);
  });
});
