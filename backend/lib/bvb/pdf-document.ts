import { IMPORT_LIMITS } from "./contract.ts";

export type PdfTextItem = {
  text: string;
  x: number;
  y: number;
  width: number;
  page: number;
};

export type PdfImage = {
  width: number;
  height: number;
  rgba: Uint8Array;
  page: number;
};

export type PdfReadErrorCode =
  | "unsupported_media_type"
  | "file_too_large"
  | "corrupted_pdf"
  | "password_protected"
  | "empty_pdf"
  | "scan_not_supported"
  | "not_bvb_document";

export class PdfReadError extends Error {
  readonly code: PdfReadErrorCode;
  readonly httpStatus: number;

  constructor(code: PdfReadErrorCode, message: string, httpStatus: number) {
    super(message);
    this.name = "PdfReadError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export type ReadPdfResult = {
  pageCount: number;
  items: PdfTextItem[];
  images: PdfImage[];
};

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d];

export function assertPdfUpload(bytes: Uint8Array, declaredType?: string | null): void {
  if (bytes.byteLength === 0) {
    throw new PdfReadError("empty_pdf", "PDF is empty", 422);
  }
  if (bytes.byteLength > IMPORT_LIMITS.maxBytes) {
    throw new PdfReadError("file_too_large", "PDF exceeds the size limit", 413);
  }
  const type = (declaredType ?? "").toLowerCase();
  if (type && type !== "application/pdf" && type !== "application/x-pdf" && type !== "application/octet-stream") {
    throw new PdfReadError("unsupported_media_type", "Only PDF uploads are accepted", 415);
  }
  const looksPdf = PDF_HEADER.every((byte, index) => bytes[index] === byte);
  if (!looksPdf) {
    throw new PdfReadError(
      type.includes("pdf") ? "corrupted_pdf" : "unsupported_media_type",
      looksPdf ? "PDF is damaged" : "Only PDF uploads are accepted",
      type.includes("pdf") ? 422 : 415,
    );
  }
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 4096))).toString("latin1");
  if (head.includes("/Encrypt")) {
    throw new PdfReadError("password_protected", "Password-protected PDF is not supported", 422);
  }
}

type PdfJsTextItem = {
  str?: string;
  transform?: number[];
  width?: number;
};

type PdfJsImage = {
  width?: number;
  height?: number;
  kind?: number;
  data?: Uint8Array;
};

export async function readPdf(bytes: Uint8Array, declaredType?: string | null): Promise<ReadPdfResult> {
  assertPdfUpload(bytes, declaredType);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  type PdfJsDocument = {
    numPages: number;
    getPage: (page: number) => Promise<{
      getTextContent: () => Promise<{ items: unknown[] }>;
      getOperatorList: () => Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
      objs: { get: (name: string, callback: (value: PdfJsImage) => void) => unknown };
    }>;
  };
  let document: PdfJsDocument;
  try {
    const loading = pdfjs.getDocument({
      data: Uint8Array.from(bytes),
      disableWorker: true,
      isEvalSupported: false,
      useSystemFonts: false,
    } as Parameters<typeof pdfjs.getDocument>[0]);
    document = await loading.promise as PdfJsDocument;
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message : "";
    if (name === "PasswordException" || /password/i.test(message)) {
      throw new PdfReadError("password_protected", "Password-protected PDF is not supported", 422);
    }
    throw new PdfReadError("corrupted_pdf", "PDF is damaged", 422);
  }

  if (!Number.isInteger(document.numPages) || document.numPages < 1) {
    throw new PdfReadError("empty_pdf", "PDF has no pages", 422);
  }
  if (document.numPages > IMPORT_LIMITS.maxPages) {
    throw new PdfReadError("file_too_large", "PDF has too many pages", 413);
  }

  const items: PdfTextItem[] = [];
  const images: PdfImage[] = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    for (const item of content.items as PdfJsTextItem[]) {
      const text = typeof item.str === "string" ? item.str.trim() : "";
      if (!text || /https?:\/\//i.test(text)) continue;
      const transform = item.transform ?? [];
      items.push({
        text,
        x: Number(transform[4] ?? 0),
        y: Number(transform[5] ?? 0),
        width: Number(item.width ?? 0),
        page: pageNumber,
      });
    }
    const operators = await page.getOperatorList();
    const names: string[] = [];
    for (let index = 0; index < operators.fnArray.length; index += 1) {
      const fn = operators.fnArray[index];
      if (fn !== pdfjs.OPS.paintImageXObject && fn !== pdfjs.OPS.paintImageXObjectRepeat) continue;
      const name = operators.argsArray[index]?.[0];
      if (typeof name === "string") names.push(name);
    }
    for (const name of names) {
      const image = await new Promise<PdfJsImage | null>((resolve) => {
        try {
          const returned = page.objs.get(name, resolve);
          if (returned && typeof (returned as Promise<PdfJsImage>).then === "function") {
            void (returned as Promise<PdfJsImage>).then(resolve, () => resolve(null));
          }
        } catch {
          resolve(null);
        }
      });
      if (!image?.data || !image.width || !image.height) continue;
      if (image.kind !== 2 && image.kind !== 3) continue;
      const rgba = image.kind === 3 ? image.data : rgbToRgba(image.data, image.width, image.height);
      images.push({ width: image.width, height: image.height, rgba, page: pageNumber });
    }
  }

  const textLength = items.reduce((sum, item) => sum + item.text.length, 0);
  if (textLength < 40) {
    throw new PdfReadError("scan_not_supported", "PDF has no text layer", 422);
  }
  return { pageCount: document.numPages, items, images };
}

function rgbToRgba(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    rgba[index * 4] = rgb[index * 3] ?? 0;
    rgba[index * 4 + 1] = rgb[index * 3 + 1] ?? 0;
    rgba[index * 4 + 2] = rgb[index * 3 + 2] ?? 0;
    rgba[index * 4 + 3] = 255;
  }
  return rgba;
}
