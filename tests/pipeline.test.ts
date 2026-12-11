import { describe, expect, it } from "vitest";
import { cronDue } from "@/lib/scheduler";
import { chunkText } from "@/lib/pipeline/classify";
import { archiveDirKey, archivedName, type ArchiveTarget } from "@/lib/storage/local";
import { isUploadThingRef, refOfFileKey, fileKeyOfRef } from "@/lib/storage/uploadthing";

describe("cronDue (évaluateur cron réel)", () => {
  const d = (s: string) => new Date(`2026-12-11T${s}:00`); // un vendredi
  it("évalue « * * * * * » à vrai chaque minute", () => {
    expect(cronDue("* * * * *", d("09:17"))).toBe(true);
  });
  it("évalue une heure exacte", () => {
    expect(cronDue("0 9 * * *", d("09:00"))).toBe(true);
    expect(cronDue("0 9 * * *", d("09:01"))).toBe(false);
  });
  it("évalue listes et plages", () => {
    expect(cronDue("0 9,18 * * *", d("18:00"))).toBe(true);
    expect(cronDue("0 9-17 * * *", d("12:00"))).toBe(true);
    expect(cronDue("0 9-17 * * *", d("18:00"))).toBe(false);
  });
  it("évalue les pas (*/n)", () => {
    expect(cronDue("*/15 * * * *", d("09:45"))).toBe(true);
    expect(cronDue("*/15 * * * *", d("09:50"))).toBe(false);
  });
  it("rejette les expressions invalides", () => {
    expect(cronDue("* * *", d("09:00"))).toBe(false);
    expect(cronDue("abc * * * *", d("09:00"))).toBe(false);
  });
});

describe("chunkText (indexation)", () => {
  it("découpe un long texte en tranches bornées avec pages croissantes", () => {
    const chunks = chunkText("paragraphe\n\n" + "mot ".repeat(400), 200);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((c, i) => {
      expect(c.page).toBe(i + 1);
      expect(c.text.length).toBeGreaterThan(0);
    });
  });
  it("conserve un texte court en une seule tranche", () => {
    expect(chunkText("court texte")).toEqual([{ page: 1, text: "court texte" }]);
  });
});

describe("Nommage d'archive (chaîne de garde)", () => {
  const target: ArchiveTarget = {
    orgSlug: "cabinet-x",
    clientCode: "CL1",
    clientName: "Client Un",
    groupCode: "GR1",
    groupName: "Groupe Un",
    category: "FACTURES",
    receivedAt: new Date("2026-12-11T10:30:00"),
  };
  it("construit une clé de rangement structurée sans traversée", () => {
    const key = archiveDirKey(target);
    expect(key).toBe("archives/cabinet-x/CL1 - Client Un/GR1 - Groupe Un/FACTURES/2026/12");
    expect(key).not.toContain("..");
  });
  it("compose un nom horodaté client_groupe_date_stem.ext", () => {
    expect(archivedName(target, "facture mars.pdf")).toBe("CL1_GR1_20261211_103000_facture mars.pdf");
  });
  it("REJETTE honnêtement un nom de traversal (aucune écriture)", () => {
    // CDC §11.7 : un nom irrecevable lève « nom_fichier_invalide » — jamais de
    // réécriture silencieuse d'un nom suspect.
    expect(() => archivedName(target, "../../secret.pdf")).toThrow("nom_fichier_invalide");
  });
});

describe("Références objet UploadThing", () => {
  it("aller-retour clé → référence → clé", () => {
    const ref = refOfFileKey("abc-123_image.jpg");
    expect(isUploadThingRef(ref)).toBe(true);
    expect(fileKeyOfRef(ref)).toBe("abc-123_image.jpg");
  });
  it("rejette les références non UploadThing", () => {
    expect(isUploadThingRef("storage/archives/x.pdf")).toBe(false);
    expect(() => fileKeyOfRef("storage/archives/x.pdf")).toThrow("reference_stockage_invalide");
  });
});
