import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { sanitizeFilename, withCollisionSuffix, slugify, formatSize, mimeMatchesExtension, safeIntegrationConfig, safeJsonParse } from "@/lib/helpers";

describe("Mots de passe (scrypt)", () => {
  it("hache et vérifie un mot de passe correct", () => {
    const stored = hashPassword("S3cret!mondep");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("S3cret!mondep", stored)).toBe(true);
  });
  it("rejette un mot de passe incorrect", () => {
    const stored = hashPassword("S3cret!mondep");
    expect(verifyPassword("autres", stored)).toBe(false);
  });
  it("rejette un format stocké corrompu", () => {
    expect(verifyPassword("x", "plaintext")).toBe(false);
    expect(verifyPassword("x", "scrypt$invalide")).toBe(false);
  });
  it("génère un sel unique par hachage", () => {
    const a = hashPassword("motdepasse");
    const b = hashPassword("motdepasse");
    expect(a).not.toBe(b);
  });
});

describe("sanitizeFilename (anti path traversal)", () => {
  it("conserve un nom simple et son extension", () => {
    expect(sanitizeFilename("facture_2026.pdf")).toBe("facture_2026.pdf");
  });
  it("rejette toute traversée « .. » — aucune réécriture silencieuse (CDC §11.7)", () => {
    expect(() => sanitizeFilename("../../etc/passwd")).toThrow("nom_fichier_invalide");
    expect(() => sanitizeFilename("..\\..\\windows\\system32")).toThrow("nom_fichier_invalide");
    expect(() => sanitizeFilename("a/..")).toThrow("nom_fichier_invalide");
    expect(() => sanitizeFilename("..")).toThrow("nom_fichier_invalide");
  });
  it("rejette les caractères de contrôle", () => {
    expect(() => sanitizeFilename("nom\x00.pdf")).toThrow("nom_fichier_invalide");
  });
  it("neutralise les séparateurs et tronque à 180 en gardant l'extension", () => {
    const long = "a".repeat(300) + ".pdf";
    const out = sanitizeFilename(long);
    expect(out.length).toBeLessThanOrEqual(180);
    expect(out.endsWith(".pdf")).toBe(true);
  });
});

describe("withCollisionSuffix", () => {
  it("retourne le chemin libre tel quel", () => {
    expect(withCollisionSuffix("a.pdf", () => false)).toBe("a.pdf");
  });
  it("suffixe en _001 puis _002 sur collision", () => {
    const pris = new Set(["a.pdf", "a_001.pdf"]);
    expect(withCollisionSuffix("a.pdf", (p) => pris.has(p))).toBe("a_002.pdf");
  });
});

describe("slugify", () => {
  it("product un slug contraint (40 max, ascii)", () => {
    expect(slugify("Cabinet Méditerranée 2026 !")).toBe("cabinet-mediterranee-2026");
    expect(slugify("")).toBe("org");
  });
});

describe("formatSize", () => {
  it("affiche octets, kilo-octets et méga-octets", () => {
    expect(formatSize(512)).toBe("512 o");
    expect(formatSize(2048)).toBe("2.0 Ko");
    expect(formatSize(5 * 1024 * 1024)).toBe("5.0 Mo");
  });
});

describe("mimeMatchesExtension (anti déguisement)", () => {
  it("accepte les couples cohérents", () => {
    expect(mimeMatchesExtension("application/pdf", "doc.pdf")).toBe(true);
    expect(mimeMatchesExtension("image/jpeg", "photo.JPG")).toBe(true);
  });
  it("rejette extension incohérente ou MIME inconnu", () => {
    expect(mimeMatchesExtension("application/pdf", "doc.exe")).toBe(false);
    expect(mimeMatchesExtension("application/x-msdownload", "doc.exe")).toBe(false);
  });
});

describe("safeIntegrationConfig (aucun secret exposé)", () => {
  it("ne renvoie JAMAIS les clés sensibles", () => {
    const out = safeIntegrationConfig(
      "WHATSAPP_CLOUD",
      JSON.stringify({ token: "SECRET", phone: "+212", apiKey: "k" }),
    );
    expect(out).toEqual({ phone: "+212" });
  });
  it("GOOGLE_DRIVE : uniquement connectedEmail", () => {
    const out = safeIntegrationConfig("GOOGLE_DRIVE", JSON.stringify({ refreshTokenEnc: "X", connectedEmail: "a@b.c" }));
    expect(out).toEqual({ connectedEmail: "a@b.c" });
  });
});

describe("safeJsonParse", () => {
  it("retombe sur la valeur par défaut en cas de JSON invalide", () => {
    expect(safeJsonParse("{oops", [])).toEqual([]);
    expect(safeJsonParse('{"ok":1}', [])).toEqual({ ok: 1 });
    expect(safeJsonParse(null, "défaut")).toBe("défaut");
  });
});
