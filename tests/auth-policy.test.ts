import { afterEach, describe, expect, it, vi } from "vitest";
import { verificationApplicable } from "@/lib/auth-policy";
import { emailVerification, emailReinitialisation } from "@/lib/emails";

/**
 * Politique d'accès — vérification d'adresse e-mail (mission auth 2026-12).
 * Les trois régimes honnêtes doivent être exacts : jamais de verrouillage
 * définitif (production sans canal d'envoi), jamais d'accès non vérifié
 * là où un lien peut être délivré.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("verificationApplicable()", () => {
  it("exige la vérification en production avec Resend configuré", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    expect(verificationApplicable()).toBe(true);
  });

  it("exige la vérification en développement SANS Resend (reveal local)", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RESEND_API_KEY", "");
    expect(verificationApplicable()).toBe(true);
  });

  it("n'exige PAS la vérification en production sans canal d'envoi (mode dégradé honnête)", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RESEND_API_KEY", "");
    expect(verificationApplicable()).toBe(false);
  });
});

describe("E-mails transactionnels localisés", () => {
  const lien = "https://app.hesyd.one/verification-email?token=abc123";

  it("vérification FR : sujet, corps et CTA en français, lien inclus", () => {
    const m = emailVerification("fr", "op@hesyd.test", lien);
    expect(m.subject).toContain("Vérification");
    expect(m.html).toContain("Vérifier mon adresse e-mail");
    expect(m.html).toContain("op@hesyd.test");
    expect(m.html).toContain(lien);
    expect(m.html).not.toContain("Verify");
  });

  it("vérification EN : sujet et CTA en anglais, lien inclus", () => {
    const m = emailVerification("en", "op@hesyd.test", lien);
    expect(m.subject).toContain("Verify");
    expect(m.html).toContain("Verify my e-mail address");
    expect(m.html).toContain(lien);
    expect(m.html).not.toContain("Vérifier mon adresse");
  });

  it("réinitialisation FR/EN : durées exactes (1 h) et lien unique inclus", () => {
    const fr = emailReinitialisation("fr", "op@hesyd.test", "https://app.hesyd.one/reinitialisation?token=z");
    const en = emailReinitialisation("en", "op@hesyd.test", "https://app.hesyd.one/reinitialisation?token=z");
    expect(fr.html).toContain("1 heure");
    expect(en.html).toContain("1 hour");
    expect(fr.html).toContain("https://app.hesyd.one/reinitialisation?token=z");
    expect(en.html).toContain("https://app.hesyd.one/reinitialisation?token=z");
    // Avertissement anti-usage-non-souhaité présent dans les deux langues
    expect(fr.html).toContain("ignorez cet e-mail");
    expect(en.html.toLowerCase()).toContain("ignore this e-mail");
  });
});
