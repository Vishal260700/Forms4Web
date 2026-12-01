import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

const maximumTemplateBytes = 5_000_000;

async function dateAgreement(path, fieldName, date) {
  const { AnnotationFlags, EncryptedPDFError, PDFDict, PDFDocument, PDFName, PDFSignature, StandardFonts } = await import("pdf-lib");
  const source = await readFile(path);
  if (source.length > maximumTemplateBytes) return null;
  let document;
  try {
    document = await PDFDocument.load(source, { updateMetadata: false });
  } catch (error) {
    if (error instanceof EncryptedPDFError) return { path };
    throw error;
  }
  const type = PDFName.of("Type");
  // PDF-LIB rewrites the document on save. Preserve signed and certified files byte for byte.
  const signature = document.catalog.has(PDFName.of("Perms")) || document.context.enumerateIndirectObjects().some(([, object]) =>
    object instanceof PDFDict && (object.has(PDFName.of("ByteRange")) ||
      object.get(type) === PDFName.of("Sig") || object.get(type) === PDFName.of("DocTimeStamp")));
  if (signature) return { path };
  const form = document.getForm();
  if (form.getFields().some(field => field instanceof PDFSignature)) return { path };
  if (form.hasXFA()) return null;
  const field = form.getTextField(fieldName);
  const hidden = AnnotationFlags.Invisible | AnnotationFlags.Hidden | AnnotationFlags.NoView;
  const visibleWidgets = field.acroField.getWidgets().filter(widget => !(widget.getFlags() & hidden));
  if (!visibleWidgets.length || field.isPassword() || field.isFileSelector()) return null;
  field.setText(date);
  field.enableReadOnly();
  for (const widget of visibleWidgets) widget.setFlag(AnnotationFlags.Print);
  field.defaultUpdateAppearances(await document.embedFont(StandardFonts.Helvetica));
  const bytes = Buffer.from(await document.save({ updateFieldAppearances: false }));
  return { bytes, date };
}

export function createProcessingAgreement({ DPA_PDF_PATH, DPA_DOWNLOAD_DATE_FIELD }, clock = Date.now) {
  const path = DPA_PDF_PATH && resolve(DPA_PDF_PATH);
  let cached;

  return async () => {
    if (!path) return null;
    try {
      const info = await stat(path);
      if (!info.isFile()) return null;
      await access(path, constants.R_OK);
      if (!DPA_DOWNLOAD_DATE_FIELD) return { path };
      if (info.size > maximumTemplateBytes) return null;

      const date = new Date(clock()).toISOString().slice(0, 10);
      const fingerprint = [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, date].join(":");
      if (fingerprint !== cached?.fingerprint) {
        cached = { fingerprint, result: dateAgreement(path, DPA_DOWNLOAD_DATE_FIELD, date).catch(() => null) };
      }
      return cached.result;
    } catch {
      return null;
    }
  };
}
