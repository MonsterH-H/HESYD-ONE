import { db } from "@/lib/db";
import { meterUsage, consumeCredits, creditsAvailable, CREDIT_COST } from "@/lib/quota";
import { putObject, readObjectRef, verifyObjectAfterWrite } from "@/lib/storage/objects";

/**
 * Livrables RÉELS : PDF (pdfkit), Excel (exceljs), Word (docx).
 * Versionnés, jamais écrasés (unicité org+titre+version), contrôle avant
 * remise effectué pour de vrai (octets relus depuis le stockage objet —
 * UploadThing en production / fs local en dev, décision D24).
 *
 * Les fichiers sont générés EN MÉMOIRE (25 Mo max) puis déposés via la couche
 * objet unifiée : plus AUCUNE écriture directe sous storage/ — compatible
 * Vercel (fs non persistant), traçable, relisible.
 */

export type DeliverableSection = {
  heading?: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: { headers: string[]; rows: string[][] };
};

export type DeliverableContent = {
  title: string;
  subtitle?: string;
  sections: DeliverableSection[];
  sources: { label: string; fileRef?: string }[];
};

function safeSegment(segment: string): string {
  return segment.normalize("NFC").replace(/[\/\\:*?"<>|\x00-\x1f\x7f]/g, "_").trim().slice(0, 70) || "livrable";
}

async function nextVersion(organizationId: string, title: string): Promise<number> {
  const last = await db.deliverable.findFirst({
    where: { organizationId, title },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  return (last?.version ?? 0) + 1;
}

// ————— PDF (généré en mémoire, aucun fichier temporaire persistant) —————

async function generatePdfBuffer(content: DeliverableContent): Promise<Buffer> {
  const PDFDocument = (await import("pdfkit")).default;
  const doc = new PDFDocument({ size: "A4", margins: { top: 64, bottom: 64, left: 56, right: 56 }, info: { Title: content.title } });
  const chunks: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve());
    doc.on("error", reject);
  });
  // En-tête registre
  doc.fontSize(9).fillColor("#8a7f72").text("HESYD ONE — REGISTRE DES LIVRABLES", { characterSpacing: 1 });
  doc.moveTo(56, doc.y + 6).lineTo(539, doc.y + 6).lineWidth(0.8).strokeColor("#c9bfb2").stroke();
  doc.moveDown(1.2);
  doc.fontSize(22).fillColor("#1d1815").font("Helvetica-Bold").text(content.title, { align: "left" });
  if (content.subtitle) {
    doc.moveDown(0.3).fontSize(11).fillColor("#5d5347").font("Helvetica").text(content.subtitle);
  }
  const dateStr = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long" }).format(new Date());
  doc.moveDown(0.5).fontSize(9).fillColor("#8a7f72").text(`Établi le ${dateStr} · document généré à partir des sources citées en fin de rapport`);
  doc.moveDown(1.4);

  for (const section of content.sections) {
    if (section.heading) {
      doc.moveDown(0.8).fontSize(13).fillColor("#54291d").font("Helvetica-Bold").text(section.heading);
      doc.moveDown(0.4);
    }
    for (const p of section.paragraphs ?? []) {
      doc.fontSize(10.5).fillColor("#1d1815").font("Helvetica").text(p, { align: "justify", lineGap: 2.4 });
      doc.moveDown(0.5);
    }
    for (const b of section.bullets ?? []) {
      doc.fontSize(10.5).fillColor("#1d1815").font("Helvetica").text("•  " + b, { indent: 14, lineGap: 2 });
    }
    if ((section.bullets?.length ?? 0) > 0) doc.moveDown(0.4);
    if (section.table) {
      const cols = section.table.headers.length;
      const colWidth = (539 - 56 - 28) / Math.max(1, cols);
      const startY = doc.y + 4;
      doc.fontSize(9).font("Helvetica-Bold").fillColor("#1d1815");
      section.table.headers.forEach((h, i) => {
        doc.text(h, 56 + i * colWidth, startY, { width: colWidth - 6, ellipsis: true });
      });
      let y = startY + 14;
      doc.font("Helvetica").fontSize(9);
      for (const row of section.table.rows) {
        if (y > 770) {
          doc.addPage();
          y = 70;
        }
        row.forEach((cell, i) => {
          doc.text(String(cell).slice(0, 60), 56 + i * colWidth, y, { width: colWidth - 6, ellipsis: true });
        });
        y += 14;
        doc.moveTo(56, y - 3).lineTo(539, y - 3).lineWidth(0.4).strokeColor("#e2dbd1").stroke();
      }
      doc.y = y + 6;
    }
  }

  // Sources
  if (content.sources.length) {
    doc.addPage();
    doc.fontSize(9).fillColor("#8a7f72").text("SOURCES UTILISÉES", { characterSpacing: 1 });
    doc.moveDown(0.6);
    doc.fontSize(9.5).fillColor("#1d1815");
    for (const s of content.sources) {
      doc.text(`— ${s.label}${s.fileRef ? ` (${s.fileRef})` : ""}`, { lineGap: 2 });
    }
  }
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

// ————— Excel —————

async function generateXlsxBuffer(content: DeliverableContent): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "HESYD ONE";
  const ws = wb.addWorksheet(content.title.slice(0, 30) || "Livrable");
  const titleRow = ws.addRow([content.title]);
  titleRow.font = { size: 14, bold: true };
  if (content.subtitle) ws.addRow([content.subtitle]);
  ws.addRow([`Établi le ${new Intl.DateTimeFormat("fr-FR", { dateStyle: "long" }).format(new Date())} — HESYD ONE`]);
  ws.addRow([]);

  for (const section of content.sections) {
    if (section.heading) {
      const h = ws.addRow([section.heading]);
      h.font = { bold: true, size: 12 };
    }
    for (const p of section.paragraphs ?? []) ws.addRow([p]);
    for (const b of section.bullets ?? []) ws.addRow(["• " + b]);
    if (section.table) {
      const headerRow = ws.addRow(section.table.headers);
      headerRow.font = { bold: true };
      headerRow.eachCell((cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1E8E0" } };
        cell.border = { bottom: { style: "thin", color: { argb: "FFC9BFB2" } } };
      });
      for (const row of section.table.rows) {
        ws.addRow(row.map((c) => (isNaN(Number(c)) ? c : Number(c))));
      }
    }
    ws.addRow([]);
  }
  if (content.sources.length) {
    const s = ws.addRow(["SOURCES UTILISÉES"]);
    s.font = { bold: true };
    for (const src of content.sources) ws.addRow(["— " + src.label]);
  }
  ws.columns.forEach((col) => {
    const headerLength = (col as unknown as { headerLength?: number }).headerLength;
    col.width = Math.min(60, Math.max(18, headerLength ?? 24));
  });
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

// ————— Word —————

async function generateDocxBuffer(content: DeliverableContent): Promise<Buffer> {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell, WidthType } = await import("docx");
  type DocxChild = import("docx").Paragraph | import("docx").Table;
  const children: DocxChild[] = [];
  children.push(new Paragraph({ children: [new TextRun({ text: "HESYD ONE — LIVRABLE", size: 16, color: "8A7F72", bold: true })] }));
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: content.title, bold: true })] }));
  if (content.subtitle) children.push(new Paragraph({ children: [new TextRun({ text: content.subtitle, italics: true })] }));
  children.push(new Paragraph({ children: [new TextRun({ text: `Établi le ${new Intl.DateTimeFormat("fr-FR", { dateStyle: "long" }).format(new Date())}`, size: 18, color: "5D5347" })] }));

  for (const section of content.sections) {
    if (section.heading) children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: section.heading, bold: true })] }));
    for (const p of section.paragraphs ?? []) children.push(new Paragraph({ alignment: AlignmentType.JUSTIFIED, children: [new TextRun(p)] }));
    for (const b of section.bullets ?? []) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(b)] }));
    if (section.table) {
      const t = new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: section.table.headers.map((h) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: h, bold: true })] })] })),
          }),
          ...section.table.rows.map(
            (r) =>
              new TableRow({
                children: r.map((c) => new TableCell({ children: [new Paragraph(String(c))] })),
              })
          ),
        ],
      });
      children.push(t);
    }
  }
  if (content.sources.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: "Sources utilisées", bold: true })] }));
    for (const s of content.sources) children.push(new Paragraph({ children: [new TextRun({ text: "— " + s.label, size: 18 })] }));
  }

  const doc = new Document({ sections: [{ children }] });
  const buf = await Packer.toBuffer(doc);
  return Buffer.from(buf);
}

// ————— Orchestration versionnée —————

export async function createDeliverable(params: {
  organizationId: string;
  orgSlug: string;
  type: "PDF" | "XLSX" | "DOCX";
  content: DeliverableContent;
  taskId?: string;
  userId?: string;
}): Promise<{ id: string; version: number; filePath: string; sizeBytes: number; qualityCheck: string }> {
  const gated = CREDIT_COST.LIVRABLE;
  if (!(await creditsAvailable(params.organizationId, gated))) {
    throw new Error("credits_insuffisants");
  }
  const version = await nextVersion(params.organizationId, params.content.title);
  const ext = params.type === "PDF" ? "pdf" : params.type === "XLSX" ? "xlsx" : "docx";
  const fileName = `${safeSegment(params.content.title)}_v${version}.${ext}`;

  // Génération réelle en mémoire
  const buffer =
    params.type === "PDF"
      ? await generatePdfBuffer(params.content)
      : params.type === "XLSX"
        ? await generateXlsxBuffer(params.content)
        : await generateDocxBuffer(params.content);

  // Dépôt réel via la couche objet + relecture intégrale (contrôle avant remise)
  const put = await putObject(`deliverables/${params.orgSlug}`, fileName, mimeOfExt(ext), buffer);
  const qc = `${await verifyObjectAfterWrite(put.ref, buffer.length)} · ${params.content.sections.length} sections · sources citées : ${params.content.sources.length}`;

  const deliverable = await db.deliverable.create({
    data: {
      organizationId: params.organizationId,
      taskId: params.taskId ?? null,
      title: params.content.title,
      type: params.type,
      version,
      status: "PRET",
      sourcesJson: JSON.stringify(params.content.sources),
      filePath: put.ref,
      sizeBytes: put.size,
      qualityCheck: qc,
      createdById: params.userId ?? null,
    },
  });
  await meterUsage({ organizationId: params.organizationId, userId: params.userId, nature: "LIVRABLE" });
  await consumeCredits(params.organizationId, gated, "CONSO_LIVRABLE", params.content.title);
  return { id: deliverable.id, version, filePath: put.ref, sizeBytes: put.size, qualityCheck: qc };
}

function mimeOfExt(ext: string): string {
  if (ext === "pdf") return "application/pdf";
  if (ext === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
}

/**
 * Lecteur des octets d'un livrable — la garde d'appartenance à
 * l'organisation est faite par la ROUTE (session ou lien signé HMAC),
 * jamais par cette fonction.
 */
export async function readDeliverable(ref: string): Promise<Buffer> {
  return readObjectRef(ref);
}

/**
 * Lecteur sûr des factures et attestations (PDF des gestes opérateur,
 * déposés via la couche objet D24). Double garde réelle :
 * 1. le chemin doit référencer une facture de CETTE organisation (base) ;
 * 2. toute référence doit appartenir à l'espace de stockage de l'application
 *    (utfs://… pour UploadThing, sous storage/ pour le repli dev) —
 *    aucune traversée hors racine possible.
 */
export async function readInvoiceFile(organizationId: string, ref: string): Promise<Buffer> {
  const known = await db.invoice.findFirst({
    where: { organizationId, filePath: ref },
    select: { id: true },
  });
  if (!known) throw new Error("facture_inconnue");
  if (!ref.startsWith("utfs://") && !ref.startsWith("storage/")) throw new Error("chemin_facture_invalide");
  return readObjectRef(ref);
}
