import { createHash } from "node:crypto";
import type { ParsedReceipt, ParsedReceiptItem } from "./carrefour-pdf";
import {
  buildNormalizedLabel,
  extractPackageMetrics,
  stripAccents,
} from "./normalize";
import {
  extractPdfDocument,
  type ExtractedPdfDocument,
  type PdfPageData,
  type PdfTextItem,
} from "./pdf-text";

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round3(n: number): number {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

function parseFrNumber(value: string): number {
  return Number(value.replace(",", ".").replace(/\s/g, ""));
}

const FRENCH_MONTHS: Record<string, number> = {
  janvier: 0,
  fevrier: 1,
  mars: 2,
  avril: 3,
  mai: 4,
  juin: 5,
  juillet: 6,
  aout: 7,
  septembre: 8,
  octobre: 9,
  novembre: 10,
  decembre: 11,
};

function parseFrenchDateText(text: string): Date | null {
  // "05 décembre 2026"
  const namedMatch = stripAccents(text).match(
    /(\d{1,2})\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\s+(\d{4})/
  );
  if (namedMatch) {
    const day = Number(namedMatch[1]);
    const month = FRENCH_MONTHS[namedMatch[2]];
    const year = Number(namedMatch[3]);
    if (month !== undefined) {
      return new Date(year, month, day, 12, 0, 0, 0);
    }
  }

  // "05/12/2026" or "05.12.2026"
  const numericMatch = text.match(/(\d{2})[/.](\d{2})[/.](\d{4})/);
  if (numericMatch) {
    return new Date(
      Number(numericMatch[3]),
      Number(numericMatch[2]) - 1,
      Number(numericMatch[1]),
      12,
      0,
      0,
      0
    );
  }

  return null;
}

function mergeAdjacentTokens(items: PdfTextItem[]): PdfTextItem[] {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const merged: PdfTextItem[] = [];
  for (const item of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      (item.str.trim() === "€" || item.str.trim() === "%") &&
      /-?\d+(?:[.,]\d+)?$/.test(prev.str.trim()) &&
      item.x - (prev.x + prev.width) < 18
    ) {
      prev.str = `${prev.str.trim()} ${item.str.trim()}`;
      prev.width = item.x + item.width - prev.x;
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

type ExtractedRowKind = "product" | "shipping" | "shipping_discount" | "discount";

interface AmazonAnchorRow {
  y: number;
  kind: ExtractedRowKind;
  qty: number;
  unitPriceHT: number;
  vatRate: number | null;
  unitPriceTTC: number;
  totalTTC: number;
  firstNumericX: number;
  labelFragments: PdfTextItem[];
}

const SHIPPING_LABEL_RE =
  /^(?:frais\s+d['’]?exp[ée]dition|frais\s+de\s+livraison|emballage\s+cadeau)/i;
const SHIPPING_DISCOUNT_RE =
  /(?:remise|promotion|r[ée]duction)\s+sur\s+les\s+frais/i;
const DISCOUNT_LABEL_RE =
  /(?:remise|promotion|coupon|pr[ée]voyez|[ée]conomisez|r[ée]duction)/i;
const IGNORED_TABLE_TEXT_RE =
  /^(?:D[ée]tails\s+de\s+la\s+facture|Description|Qt[ée]|Prix\s+Unitaire|HT|Taux\s+TVA|TTC|Total|Facture\s+Total|Total\s+[àa]\s+payer|Page\s+\d+\s+de\s+\d+)$/i;

function extractAmazonPageRows(page: PdfPageData): Array<{
  kind: ExtractedRowKind;
  rawLabel: string;
  externalCode: string | null;
  qty: number;
  unitPriceHT: number;
  vatRate: number | null;
  unitPriceTTC: number;
  totalTTC: number;
}> {
  const sorted = [...page.items].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: Array<{ y: number; items: PdfTextItem[] }> = [];
  for (const item of sorted) {
    const existing = rows.find((r) => Math.abs(r.y - item.y) <= 3.5);
    if (existing) {
      existing.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  // Locate table boundaries on the page
  const descHeader = page.items.find((it) => /^Description$/i.test(it.str.trim()));
  const detailsHeader = page.items.find((it) =>
    /^D[ée]tails\s+de\s+la\s+facture$/i.test(it.str.trim())
  );
  const tableTopY = descHeader
    ? descHeader.y - 10
    : detailsHeader
    ? detailsHeader.y - 25
    : Infinity;

  const bottomMarkers = page.items.filter((it) =>
    /^(?:Facture\s+Total|Total\s+[àa]\s+payer|Total\s+HT|Page\s+\d+\s+de\s+\d+)$/i.test(
      it.str.trim()
    )
  );
  // Keep only bottom markers below the table header (y < 420 or below tableTopY)
  const lowerMarkers = bottomMarkers.filter(
    (m) => m.y < (Number.isFinite(tableTopY) ? tableTopY - 20 : 420)
  );
  const tableBottomY =
    lowerMarkers.length > 0 ? Math.max(...lowerMarkers.map((m) => m.y)) + 4 : 0;

  const anchors: AmazonAnchorRow[] = [];

  for (const row of rows) {
    if (row.y > tableTopY || row.y < tableBottomY) continue;

    const tokens = mergeAdjacentTokens(row.items);
    const euroTokens = tokens
      .map((t) => ({
        item: t,
        match: t.str.trim().match(/^(-?\d+(?:[.,]\d{2}))\s*€$/),
      }))
      .filter(
        (x): x is { item: PdfTextItem; match: RegExpMatchArray } =>
          x.match !== null
      );

    if (euroTokens.length < 2) continue;

    // Sort euro tokens left-to-right; rightmost is Total TTC
    euroTokens.sort((a, b) => a.item.x - b.item.x);
    const firstEuro = euroTokens[0];
    const totalToken = euroTokens[euroTokens.length - 1];
    const unitTTCToken =
      euroTokens.length >= 2
        ? euroTokens[euroTokens.length - 2]
        : euroTokens[euroTokens.length - 1];
    const unitHTToken = euroTokens[0];

    const vatToken = tokens
      .map((t) => ({
        item: t,
        match: t.str.trim().match(/^(\d+(?:[.,]\d+)?)\s*%$/),
      }))
      .find(
        (x) =>
          x.match !== null &&
          x.item.x > unitHTToken.item.x - 10 &&
          x.item.x < totalToken.item.x
      );

    const qtyToken = tokens.find(
      (t) =>
        t.x < firstEuro.item.x - 4 &&
        t.x > 250 &&
        /^\d+(?:[.,]\d+)?$/.test(t.str.trim())
    );

    const firstNumericX = qtyToken
      ? Math.min(qtyToken.x, firstEuro.item.x)
      : firstEuro.item.x;

    const inlineLabelFrags = tokens.filter(
      (t) =>
        t.x < firstNumericX - 4 && !IGNORED_TABLE_TEXT_RE.test(t.str.trim())
    );
    const inlineText = inlineLabelFrags.map((f) => f.str.trim()).join(" ");

    const totalTTC = parseFrNumber(totalToken.match[1]);
    const unitPriceTTC = parseFrNumber(unitTTCToken.match[1]);
    const unitPriceHT = parseFrNumber(unitHTToken.match[1]);
    const vatRate = vatToken?.match ? parseFrNumber(vatToken.match[1]) : null;
    const qty = qtyToken ? parseFrNumber(qtyToken.str.trim()) : 1;

    let kind: ExtractedRowKind = "product";
    if (SHIPPING_DISCOUNT_RE.test(inlineText)) {
      kind = "shipping_discount";
    } else if (SHIPPING_LABEL_RE.test(inlineText)) {
      kind = "shipping";
    } else if (totalTTC < 0 || (!qtyToken && DISCOUNT_LABEL_RE.test(inlineText))) {
      kind = "discount";
    } else if (!qtyToken && euroTokens.length < 3) {
      continue;
    }

    anchors.push({
      y: row.y,
      kind,
      qty: qty > 0 ? qty : 1,
      unitPriceHT,
      vatRate,
      unitPriceTTC:
        unitPriceTTC !== 0 ? Math.abs(unitPriceTTC) : Math.abs(totalTTC / (qty > 0 ? qty : 1)),
      totalTTC,
      firstNumericX,
      labelFragments: inlineLabelFrags,
    });
  }

  if (anchors.length === 0) return [];

  // Sort anchors top-to-bottom (descending y)
  anchors.sort((a, b) => b.y - a.y);

  const labelMaxX = Math.min(...anchors.map((a) => a.firstNumericX)) - 6;

  // Assign wrapped continuation fragments to the nearest anchor row ABOVE them
  for (const item of page.items) {
    if (item.y > tableTopY || item.y < tableBottomY) continue;
    if (item.x >= labelMaxX) continue;
    const trimmed = item.str.trim();
    if (!trimmed || IGNORED_TABLE_TEXT_RE.test(trimmed)) continue;

    // Skip if already part of an anchor's inline row
    const onSameRow = anchors.some((a) => Math.abs(a.y - item.y) <= 3.5);
    if (onSameRow) continue;

    let bestAnchor: AmazonAnchorRow | null = null;
    let bestDist = Infinity;
    for (const anchor of anchors) {
      if (anchor.y >= item.y - 4) {
        const dist = anchor.y - item.y;
        if (dist < bestDist) {
          bestDist = dist;
          bestAnchor = anchor;
        }
      }
    }

    if (bestAnchor && bestAnchor.kind === "product" && bestDist <= 80) {
      bestAnchor.labelFragments.push(item);
    }
  }

  return anchors
    .map((anchor) => {
      const sortedFrags = [...anchor.labelFragments].sort((a, b) => {
        if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
        return a.x - b.x;
      });
      let joined = sortedFrags
        .map((f) => f.str.trim())
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

      let externalCode: string | null = null;
      const asinMatch = joined.match(/\bASIN\s*:\s*([A-Z0-9]{10})\b/i);
      if (asinMatch) {
        externalCode = asinMatch[1].toUpperCase();
        joined = joined
          .replace(/\bASIN\s*:\s*[A-Z0-9]{10}\b/gi, "")
          .replace(/\s+/g, " ")
          .trim();
      }

      return {
        kind: anchor.kind,
        rawLabel: joined,
        externalCode,
        qty: anchor.qty,
        unitPriceHT: anchor.unitPriceHT,
        vatRate: anchor.vatRate,
        unitPriceTTC: anchor.unitPriceTTC,
        totalTTC: anchor.totalTTC,
      };
    })
    .filter((row) => row.rawLabel.length > 0);
}

/**
 * Parse an Amazon.fr VAT invoice from an already-extracted PDF document.
 */
export function parseAmazonFromDocument(
  doc: ExtractedPdfDocument,
  fileName?: string
): ParsedReceipt {
  const joinedText = doc.allLines.join("\n");

  // 1. Metadata: Order ID, Invoice Number, Store/Website, Seller, Purchase Date
  let orderId = "";
  for (const line of doc.allLines) {
    const m = line.match(
      /Num[ée]ro\s+de\s+la\s+commande\s*:?\s*(\d{3}-\d{7}-\d{7})/i
    );
    if (m) {
      orderId = m[1];
      break;
    }
  }
  if (!orderId) {
    const anyOrder = joinedText.match(/\b(\d{3}-\d{7}-\d{7})\b/);
    if (anyOrder) orderId = anyOrder[1];
  }

  let invoiceNumber = "";
  for (const line of doc.allLines) {
    const m = line.match(
      /Num[ée]ro\s+de\s+la\s+facture\s*:?\s*([A-Z0-9-]{6,})/i
    );
    if (m) {
      invoiceNumber = m[1].trim();
      break;
    }
  }

  let seller = "";
  for (const line of doc.allLines) {
    const m = line.match(/^Vendu\s+par\s+(.+)$/i);
    if (m && m[1].trim()) {
      seller = m[1].trim();
      break;
    }
  }

  let purchaseDate: Date | null = null;
  for (const line of doc.allLines) {
    if (/Date\s+de\s+la\s+commande/i.test(line)) {
      purchaseDate = parseFrenchDateText(line);
      if (purchaseDate) break;
    }
  }
  if (!purchaseDate) {
    for (const line of doc.allLines) {
      if (/Date\s+de\s+la\s+facture/i.test(line)) {
        purchaseDate = parseFrenchDateText(line);
        if (purchaseDate) break;
      }
    }
  }
  if (!purchaseDate) {
    purchaseDate = new Date();
  }

  let storeName = "Amazon.fr";
  const siteMatch = joinedText.match(/www\.(amazon\.[a-z.]+)/i);
  if (siteMatch) {
    const domain = siteMatch[1].toLowerCase();
    storeName = domain.charAt(0).toUpperCase() + domain.slice(1);
  }

  const hashFallback = createHash("sha256")
    .update(`${orderId}|${invoiceNumber}|${doc.allLines.length}`)
    .digest("hex")
    .slice(0, 12);

  const ticketKey = orderId || invoiceNumber || hashFallback;
  const externalId = invoiceNumber
    ? `amazon-inv-${invoiceNumber}`
    : `amazon-${ticketKey}`;

  // 2. Extract table rows across all pages
  const extractedRows = doc.pages.flatMap((page) => extractAmazonPageRows(page));

  const items: ParsedReceiptItem[] = [];
  let shippingFees = 0;
  let globalDiscount = 0;

  for (const row of extractedRows) {
    if (row.kind === "shipping") {
      shippingFees = round2(shippingFees + Math.max(0, row.totalTTC));
      continue;
    }
    if (row.kind === "shipping_discount") {
      shippingFees = round2(
        Math.max(0, shippingFees - Math.abs(row.totalTTC))
      );
      continue;
    }
    if (row.kind === "discount") {
      const disc = round2(Math.abs(row.totalTTC));
      if (disc > 0) {
        const lastItem = items[items.length - 1];
        if (lastItem && disc <= lastItem.totalPrice + 0.01) {
          lastItem.immediateDiscount = round2(
            lastItem.immediateDiscount + disc
          );
        } else {
          globalDiscount = round2(globalDiscount + disc);
        }
      }
      continue;
    }

    const grossTotal = round2(Math.max(0, row.totalTTC));
    const unitPriceTTC =
      row.unitPriceTTC > 0
        ? round2(row.unitPriceTTC)
        : round2(grossTotal / row.qty);

    items.push({
      lineIndex: items.length,
      rawLabel: row.rawLabel,
      normalizedLabel: buildNormalizedLabel(row.rawLabel),
      externalCode: row.externalCode,
      vatRate: row.vatRate,
      quantity: round3(row.qty),
      unitPrice: unitPriceTTC,
      totalPrice: grossTotal,
      immediateDiscount: 0,
      loyaltyDiscount: 0,
      netTotalPrice: grossTotal,
      netUnitPrice: round2(row.qty > 0 ? grossTotal / row.qty : grossTotal),
      weightKg: null,
      volumeL: null,
      pricePerKgOrL: null,
      netPricePerKgOrL: null,
      unitType: "piece",
    });
  }

  if (items.length === 0) {
    throw new Error(
      `Aucun article détecté dans la facture Amazon${
        fileName ? ` (${fileName})` : ""
      }.`
    );
  }

  // Prorate any global discount across items proportionally (largest-remainder cents)
  const afterImmediateSum = round2(
    items.reduce(
      (s, it) => s + Math.max(0, it.totalPrice - it.immediateDiscount),
      0
    )
  );
  if (globalDiscount > 0 && afterImmediateSum > 0) {
    const totalCents = Math.round(globalDiscount * 100);
    const allocations = items.map((it, idx) => {
      const base = Math.max(0, it.totalPrice - it.immediateDiscount);
      const exact = (totalCents * base) / afterImmediateSum;
      const floor = Math.floor(exact);
      return { idx, floor, frac: exact - floor };
    });
    let remainder =
      totalCents - allocations.reduce((s, a) => s + a.floor, 0);
    for (const alloc of [...allocations].sort((a, b) => b.frac - a.frac)) {
      if (remainder <= 0) break;
      alloc.floor += 1;
      remainder -= 1;
    }
    for (const alloc of allocations) {
      items[alloc.idx].immediateDiscount = round2(
        items[alloc.idx].immediateDiscount + alloc.floor / 100
      );
    }
  }

  // Recompute net prices and package metrics
  for (const item of items) {
    item.netTotalPrice = round2(
      Math.max(0, item.totalPrice - item.immediateDiscount)
    );
    item.netUnitPrice = round2(
      item.quantity > 0 ? item.netTotalPrice / item.quantity : item.netTotalPrice
    );

    const pkg = extractPackageMetrics(item.rawLabel, item.quantity);
    if (pkg.weightKg !== null) {
      item.weightKg = round3(pkg.weightKg);
      item.unitType = "kg";
      item.pricePerKgOrL = round2(item.totalPrice / item.weightKg);
    } else if (pkg.volumeL !== null) {
      item.volumeL = round3(pkg.volumeL);
      item.unitType = "L";
      item.pricePerKgOrL = round2(item.totalPrice / item.volumeL);
    }

    const metricAmount = item.weightKg ?? item.volumeL;
    if (metricAmount && metricAmount > 0) {
      item.netPricePerKgOrL = round2(item.netTotalPrice / metricAmount);
    }
  }

  // Extract footer invoice total
  let parsedTotalPaid: number | null = null;
  for (const line of doc.allLines) {
    const m = line.match(
      /^(?:Facture\s+Total|Total\s+[àa]\s+payer)\s+(-?\d+(?:[.,]\d{2}))\s*€?/i
    );
    if (m) {
      parsedTotalPaid = parseFrNumber(m[1]);
      if (/Facture\s+Total/i.test(line)) break;
    }
  }

  const totalBeforeDiscount = round2(
    items.reduce((s, it) => s + it.totalPrice, 0)
  );
  const totalImmediateDiscount = round2(
    items.reduce((s, it) => s + it.immediateDiscount, 0)
  );
  const computedTotalPaid = round2(
    items.reduce((s, it) => s + it.netTotalPrice, 0) + shippingFees
  );
  const totalPaid =
    parsedTotalPaid !== null &&
    Math.abs(parsedTotalPaid - computedTotalPaid) <= 0.05
      ? round2(parsedTotalPaid)
      : parsedTotalPaid !== null && totalImmediateDiscount === 0 && shippingFees === 0
      ? round2(parsedTotalPaid)
      : computedTotalPaid;

  // Build anonymized summary (never persist customer name, billing/shipping address, or payment reference)
  const anonymizedSummary = [
    `Facture PDF Amazon #${ticketKey}${
      invoiceNumber ? ` (${invoiceNumber})` : ""
    }`,
    `Boutique: ${storeName}${seller ? ` · Vendu par ${seller}` : ""}`,
    `Date: ${purchaseDate.toISOString()}`,
    ...items.map(
      (it) =>
        `- [${it.externalCode ?? "NO-ASIN"}] ${it.rawLabel} | ${it.quantity} x ${it.unitPrice.toFixed(
          2
        )}€ -> ${it.netTotalPrice.toFixed(2)}€`
    ),
    `Livraison: ${shippingFees.toFixed(
      2
    )}€ | Remises: -${totalImmediateDiscount.toFixed(
      2
    )}€ | Total: ${totalPaid.toFixed(2)}€`,
  ].join("\n");

  return {
    retailer: "amazon",
    externalId,
    ticketKey,
    storeName,
    storeCode: null,
    purchaseDate,
    totalBeforeDiscount,
    totalImmediateDiscount,
    globalDiscount: 0,
    extraFees: shippingFees,
    totalPaid,
    loyaltyCredited: 0,
    paymentMethod: seller ? `Amazon (${seller})` : "Facture PDF Amazon",
    barcode: null,
    fileName: fileName ?? null,
    rawText: anonymizedSummary,
    items,
  };
}

/**
 * Parse an Amazon.fr PDF invoice buffer into structured receipt + item records.
 */
export async function parseAmazonReceiptPdf(
  buffer: Buffer,
  fileName?: string
): Promise<ParsedReceipt> {
  const doc = await extractPdfDocument(buffer);
  return parseAmazonFromDocument(doc, fileName);
}
