import { describe, expect, it } from "vitest";
import { generateTotpSecret, totpAt, otpauthUri } from "@/lib/totp";

describe("TOTP (RFC 6238)", () => {
  it("génère un secret base32 décodable de 20 octets (32 caractères)", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  });

  it("vérifie le vecteur RFC 6238 (SHA1) : secret complet « 12345678901234567890 »", () => {
    // Vecteur RFC 6238 : T=59 s → pas 1 → 8 chiffres 94287082 → 6 chiffres 287082 ;
    // T=1111111109 s → pas 37037036 → 8 chiffres 07081804 → 6 chiffres 081804.
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // base32 du secret ASCII de 20 octets
    expect(totpAt(secret, 1)).toBe("287082");
    expect(totpAt(secret, 37037036)).toBe("081804");
  });

  it("produit le même code pour le même pas (déterminisme)", () => {
    const secret = generateTotpSecret();
    expect(totpAt(secret, 12345)).toBe(totpAt(secret, 12345));
    expect(totpAt(secret, 12345)).not.toBe(totpAt(secret, 12346));
  });

  it("construit une URI otpauth valide pour les authenticateurs", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXP", "user@example.com");
    expect(uri).toContain("otpauth://totp/");
    expect(uri).toContain("secret=JBSWY3DPEHPK3PXP");
    expect(uri).toContain("algorithm=SHA1&digits=6&period=30");
  });
});
