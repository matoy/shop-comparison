import {
  parseCarrefourFromDocument,
  type ParsedReceipt,
} from "./carrefour-pdf";
import { parseMonoprixFromDocument } from "./monoprix-pdf";
import {
  parseAmazonFromDocument,
  parseAmazonReceiptPdf,
} from "./amazon-pdf";
import { extractPdfDocument } from "./pdf-text";

export type {
  ParsedReceipt,
  ParsedReceiptItem,
  Retailer,
} from "./carrefour-pdf";

export {
  parseAmazonGdprFiles,
  type AmazonParseStats,
  type AmazonGdprParseResult,
} from "./amazon-gdpr";

export { parseAmazonFromDocument, parseAmazonReceiptPdf };

/**
 * Auto-detect whether a PDF buffer is a Monoprix Courses invoice, an Amazon invoice,
 * or a Carrefour ticket and parse it accordingly.
 */
export async function parseReceiptPdf(
  buffer: Buffer,
  fileName?: string
): Promise<ParsedReceipt> {
  const doc = await extractPdfDocument(buffer);
  const joinedText = doc.allLines.join("\n");

  const isMonoprix =
    /MONOPRIX\.fr|Monoprix\s+Exploitation|N°\s*de\s*facture\s*:/i.test(
      joinedText
    );

  if (isMonoprix) {
    return parseMonoprixFromDocument(doc, fileName);
  }

  const isAmazon =
    /www\.amazon\.[a-z.]+|Amazon\s+EU\s+S\.|Amazon\s+Services\s+Europe/i.test(
      joinedText
    ) ||
    (/Num[ée]ro\s+de\s+la\s+commande/i.test(joinedText) &&
      /\b\d{3}-\d{7}-\d{7}\b/.test(joinedText) &&
      (/D[ée]tails\s+de\s+la\s+facture/i.test(joinedText) ||
        /\bASIN\s*:\s*[A-Z0-9]{10}\b/i.test(joinedText)));

  if (isAmazon) {
    return parseAmazonFromDocument(doc, fileName);
  }

  return parseCarrefourFromDocument(doc, fileName);
}
