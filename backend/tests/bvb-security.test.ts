import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import test from "node:test";

import { IMPORT_LIMITS } from "../lib/bvb/contract.ts";
import { PdfReadError, assertPdfUpload, readPdf } from "../lib/bvb/pdf-document.ts";
import { parseBvbPdf } from "../lib/bvb/parse.ts";
import { extractTextFields } from "../lib/bvb/parse-text.ts";
import { readGradeField } from "../lib/bvb/store.ts";

async function pdfWithText(lines: string[], pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < pages; index += 1) {
    const page = doc.addPage();
    lines.forEach((line, lineIndex) => {
      page.drawText(line, { font, size: 12, x: 48, y: 760 - lineIndex * 18 });
    });
  }
  return doc.save();
}

test("an empty upload is rejected before parsing", () => {
  assert.throws(() => assertPdfUpload(new Uint8Array()), (error: unknown) => error instanceof PdfReadError && error.code === "empty_pdf");
});

test("a non-pdf payload is rejected by signature", () => {
  const bytes = Uint8Array.from(Buffer.from("not a pdf"));
  assert.throws(() => assertPdfUpload(bytes, "image/png"), (error: unknown) => error instanceof PdfReadError && error.code === "unsupported_media_type");
});

test("a password marker is rejected without sending the file anywhere", () => {
  const bytes = Uint8Array.from(Buffer.from("%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >>"));
  assert.throws(() => assertPdfUpload(bytes, "application/pdf"), (error: unknown) => error instanceof PdfReadError && error.code === "password_protected");
});

test("a file over the size limit is rejected", () => {
  const bytes = new Uint8Array(IMPORT_LIMITS.maxBytes + 1);
  bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
  assert.throws(() => assertPdfUpload(bytes, "application/pdf"), (error: unknown) => error instanceof PdfReadError && error.code === "file_too_large");
});

test("a PDF without a text layer asks for manual review via scan_not_supported", async () => {
  const doc = await PDFDocument.create();
  doc.addPage().drawRectangle({ x: 20, y: 20, width: 40, height: 40 });
  await assert.rejects(readPdf(await doc.save(), "application/pdf"), (error: unknown) => error instanceof PdfReadError && error.code === "scan_not_supported");
});

test("a text PDF that is not Bilet v Budushchee is rejected", async () => {
  const bytes = await pdfWithText(["This plain document is long enough to contain a text layer and is not a diagnostic."]);
  await assert.rejects(
    parseBvbPdf({ bytes, declaredType: "application/pdf", uploadId: "security", fileName: "ignored.pdf", grade: 8, gradeProvenance: "confirmed_by_user" }),
    (error: unknown) => error instanceof PdfReadError && error.code === "not_bvb_document",
  );
});

test("a damaged PDF body is corrupted_pdf and the message does not echo the parser internals", async () => {
  const bytes = Uint8Array.from(Buffer.from("%PDF-1.4\n1 0 obj << >> stream\n????\nendstream\ntrailer <<>>\n%%EOF"));
  await assert.rejects(readPdf(bytes, "application/pdf"), (error: unknown) => {
    return error instanceof PdfReadError && error.code === "corrupted_pdf" && error.message.includes("повреждён");
  });
});

test("more pages than the contract allows are rejected", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < IMPORT_LIMITS.maxPages + 1; index += 1) doc.addPage().drawText("page", { font, x: 40, y: 700, size: 12 });
  await assert.rejects(readPdf(await doc.save(), "application/pdf"), (error: unknown) => error instanceof PdfReadError && error.code === "file_too_large");
});

test("headings without numbers do not become zero scores", () => {
  const extracted = extractTextFields([
    { text: "Мои интересы", x: 40, y: 700, width: 80, page: 1 },
    { text: "Среды", x: 40, y: 660, width: 40, page: 1 },
    { text: "Аграрная среда", x: 40, y: 620, width: 90, page: 1 },
    { text: "Твои интересы", x: 40, y: 400, width: 80, page: 1 },
  ]);
  assert.equal(extracted.recognized, true);
  assert.equal(extracted.environments.agrarian, undefined);
  assert.equal(Object.values(extracted.environments).some((value) => value === 0), false);
});

test("grade is required from the user and is not inferred", () => {
  assert.deepEqual(readGradeField(null), { ok: false, code: "grade_required" });
  assert.deepEqual(readGradeField("5"), { ok: false, code: "grade_invalid" });
  assert.deepEqual(readGradeField("12"), { ok: false, code: "grade_invalid" });
  assert.deepEqual(readGradeField("8"), { ok: true, grade: 8 });
});
