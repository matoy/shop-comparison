import { createHash } from "node:crypto";
import type { ParsedReceipt, ParsedReceiptItem } from "./carrefour-pdf";
import {
  buildNormalizedLabel,
  extractPackageMetrics,
  stripAccents,
} from "./normalize";
import {
  extractPdfDocument,
  groupTextItemsIntoLines,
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

function parseNumber(value: string): number {
  return Number(value.replace(",", ".").replace(/\s/g, ""));
}

const LEGAL_FOOTER_Y = 115;

const IGNORED_LABEL_RE =
  /^(?:Nb\s+sac\(s\)\s+livr[ée]\(s\)|Code\s+EAN13|Libell[ée]|Qt[ée]|Cd[ée]e|Livr[ée]e|TVA%|Prix\s+Unit|HT|TTC|Remise\s+TTC|Montant)/i;

const UNAVAILABLE_MARKER_RE =
  /indisponible.*pas\s+[ée]t[ée]\s+factur[ée]/i;

const BILLED_SECTION_MARKER_RE =
  /articles?\s+(?:r[ée]ceptionn[ée]s|remplac[ée]s)/i;

const RECAP_MARKER_RE = /R[ée]capitulatif\s+de\s+votre\s+facture/i;

/**
 * Detect whether extracted PDF text belongs to a Carrefour Drive invoice.
 */
export function isCarrefourDriveDocument(joinedText: string): boolean {
  return (
    /CARREFOUR\s+DRIVE/i.test(joinedText) &&
    (/Code\s+EAN13/i.test(joinedText) ||
      /Carrefour\s+Drive\s*-\s*SNC/i.test(joinedText) ||
      RECAP_MARKER_RE.test(joinedText))
  );
}

interface DriveExtractedRow {
  ean13: string;
  rawLabel: string;
  qtyOrdered: number;
  qtyDelivered: number;
  vatRate: number | null;
  unitPriceHT: number;
  unitPriceTTC: number;
  remiseTTC: number | null;
  montantTTC: number;
}

function extractNumericValue(raw: string): number | null {
  const cleaned = raw.trim().replace(/[€%]/g, "").trim();
  if (!/^-?\d+(?:[.,]\d+)?$/.test(cleaned)) return null;
  const num = parseNumber(cleaned);
  return Number.isFinite(num) ? num : null;
}

function extractStoreName(doc: ExtractedPdfDocument): string {
  const page1 = doc.pages[0];
  if (page1 && page1.items.length > 0) {
    const topLeft = page1.items.filter((it) => it.x < 200 && it.y >= 700);
    const cityItem = topLeft.find((it) => /^\d{5}\s+.+$/.test(it.str.trim()));
    if (cityItem) {
      return `CARREFOUR DRIVE ${cityItem.str.trim().replace(/\s+/g, " ")}`;
    }
  }
  return "CARREFOUR DRIVE";
}

function extractDriveTableRows(pages: PdfPageData[]): DriveExtractedRow[] {
  const rows: DriveExtractedRow[] = [];
  let inUnavailableSection = false;

  for (const page of pages) {
    const pageText = page.lines.join("\n");
    if (RECAP_MARKER_RE.test(pageText)) {
      break;
    }

    const billedMarker = page.items.find((it) =>
      BILLED_SECTION_MARKER_RE.test(it.str.trim())
    );
    const unavailableMarker = page.items.find((it) =>
      UNAVAILABLE_MARKER_RE.test(it.str.trim())
    );

    if (inUnavailableSection && !billedMarker) {
      continue;
    }
    if (billedMarker && (!unavailableMarker || billedMarker.y > unavailableMarker.y)) {
      inUnavailableSection = false;
    }

    // Locate the first "Code EAN13" header inside the billed region
    const eanHeaders = page.items
      .filter((it) => /^Code\s+EAN13$/i.test(it.str.trim()))
      .sort((a, b) => b.y - a.y);

    const activeHeader = eanHeaders.find(
      (h) => !unavailableMarker || h.y > unavailableMarker.y
    );
    const tableTopY = activeHeader ? activeHeader.y - 8 : 530;

    // Exclude items at or below unavailable marker on the same page
    const tableBottomY = unavailableMarker
      ? Math.max(LEGAL_FOOTER_Y, unavailableMarker.y + 4)
      : LEGAL_FOOTER_Y;

    // Derive column boundaries from header items when available
    const libelleHeader = page.items.find(
      (it) =>
        /^Libell[ée]$/i.test(it.str.trim()) &&
        (!activeHeader || Math.abs(it.y - activeHeader.y) <= 12)
    );
    const qtyHeaderItems = page.items.filter(
      (it) =>
        /^(?:Qt[ée]|Cd[ée]e)$/i.test(it.str.trim()) &&
        it.x >= 250 &&
        (!activeHeader || Math.abs(it.y - activeHeader.y) <= 14)
    );

    const eanMaxX = activeHeader
      ? Math.max(88, activeHeader.x + activeHeader.width + 6)
      : 88;
    const labelMinX = eanMaxX;
    const qtyMinX =
      qtyHeaderItems.length > 0
        ? Math.min(...qtyHeaderItems.map((it) => it.x)) - 13
        : libelleHeader
        ? Math.max(300, libelleHeader.x + 80)
        : 300;

    const eanAnchors = page.items
      .filter(
        (it) =>
          it.y < tableTopY &&
          it.y > tableBottomY &&
          it.x < eanMaxX &&
          /^\d{8,14}$/.test(it.str.trim())
      )
      .sort((a, b) => b.y - a.y);

    const anchorRows = eanAnchors.map((anchor) => ({
      anchor,
      labelFragments: [] as PdfTextItem[],
    }));

    if (anchorRows.length > 0) {
      // Assign label fragments in the label X-band to their nearest EAN anchor vertically
      for (const it of page.items) {
        if (it.y >= tableTopY || it.y <= tableBottomY) continue;
        if (it.x < labelMinX || it.x >= qtyMinX) continue;
        const trimmed = it.str.trim();
        if (!trimmed || IGNORED_LABEL_RE.test(trimmed)) continue;

        let bestRow: (typeof anchorRows)[number] | null = null;
        let bestDist = Infinity;
        for (const aRow of anchorRows) {
          const dist = Math.abs(it.y - aRow.anchor.y);
          if (dist < bestDist) {
            bestDist = dist;
            bestRow = aRow;
          }
        }
        if (bestRow && bestDist <= 22) {
          bestRow.labelFragments.push(it);
        }
      }

      for (const aRow of anchorRows) {
        const numericTokens = page.items
          .filter(
            (it) =>
              it.x >= qtyMinX &&
              it.y < tableTopY &&
              it.y > tableBottomY &&
              Math.abs(it.y - aRow.anchor.y) <= 4
          )
          .map((it) => ({
            x: it.x,
            value: extractNumericValue(it.str),
          }))
          .filter((t): t is { x: number; value: number } => t.value !== null)
          .sort((a, b) => a.x - b.x);

        if (numericTokens.length < 6) continue;

        const vals = numericTokens.map((t) => t.value);
        let qtyOrdered: number;
        let qtyDelivered: number;
        let vatRate: number | null;
        let unitPriceHT: number;
        let unitPriceTTC: number;
        let remiseTTC: number | null;
        let montantTTC: number;

        if (vals.length >= 7) {
          [
            qtyOrdered,
            qtyDelivered,
            vatRate,
            unitPriceHT,
            unitPriceTTC,
            remiseTTC,
            montantTTC,
          ] = vals.slice(0, 7);
        } else {
          [
            qtyOrdered,
            qtyDelivered,
            vatRate,
            unitPriceHT,
            unitPriceTTC,
            montantTTC,
          ] = vals;
          remiseTTC = null;
        }

        if (qtyDelivered <= 0) continue;

        const sortedFrags = [...aRow.labelFragments].sort((a, b) => {
          if (Math.abs(a.y - b.y) > 2.8) return b.y - a.y;
          return a.x - b.x;
        });
        const rawLabel = sortedFrags
          .map((f) => f.str.trim())
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();

        if (!rawLabel) continue;

        rows.push({
          ean13: aRow.anchor.str.trim(),
          rawLabel,
          qtyOrdered,
          qtyDelivered,
          vatRate,
          unitPriceHT,
          unitPriceTTC,
          remiseTTC,
          montantTTC,
        });
      }
    }

    if (unavailableMarker) {
      inUnavailableSection = true;
    }
  }

  return rows;
}

interface DiscountEntry {
  label: string;
  amount: number;
}

function extractColumnEntries(
  items: PdfTextItem[],
  yTolerance = 4
): DiscountEntry[] {
  const lines = groupTextItemsIntoLines(items, yTolerance);
  const entries: DiscountEntry[] = [];
  for (const line of lines) {
    const m = line.match(/^(.+?)\s+(-?\d+(?:[.,]\d+)?)\s*€$/);
    if (!m) continue;
    const label = m[1].trim();
    const amount = Math.abs(parseNumber(m[2]));
    if (!label || !Number.isFinite(amount)) continue;
    entries.push({ label, amount: round2(amount) });
  }
  return entries;
}

function extractSavingsBreakdown(pages: PdfPageData[]): {
  appliedDiscounts: DiscountEntry[];
  loyaltyBreakdown: DiscountEntry[];
  parsedCagnotteTotal: number | null;
} {
  const appliedDiscounts: DiscountEntry[] = [];
  const loyaltyBreakdown: DiscountEntry[] = [];
  const seenApplied = new Set<string>();
  const seenLoyalty = new Set<string>();
  let parsedCagnotteTotal: number | null = null;
  let capturedSavingsPage = false;

  for (const page of pages) {
    const appliedHeader = page.items.find((it) =>
      /^Total\s+des\s+remises\s+appliqu[ée]es$/i.test(it.str.trim())
    );
    const cagnotteHeader = page.items.find((it) =>
      /^Total\s+des\s+remises\s+cr[ée]dit[ée]es\s+sur\s+votre\s+cagnotte$/i.test(
        it.str.trim()
      )
    );

    if (!appliedHeader && !cagnotteHeader) continue;

    // Prefer extracting detailed rows from the main page containing the cagnotte header;
    // ignore orphan repeat pages that only duplicate "Total des remises appliquées".
    if (capturedSavingsPage && !cagnotteHeader) {
      continue;
    }

    const splitX = cagnotteHeader ? cagnotteHeader.x - 10 : 295;

    if (appliedHeader) {
      const leftItems = page.items.filter(
        (it) =>
          it.x < splitX &&
          it.y < appliedHeader.y - 4 &&
          it.y > LEGAL_FOOTER_Y
      );
      for (const entry of extractColumnEntries(leftItems)) {
        const key = `${stripAccents(entry.label)}::${entry.amount.toFixed(2)}`;
        if (!seenApplied.has(key)) {
          seenApplied.add(key);
          appliedDiscounts.push(entry);
        }
      }
    }

    if (cagnotteHeader) {
      capturedSavingsPage = true;

      if (parsedCagnotteTotal === null) {
        const headerRowLine = page.items.filter(
          (it) =>
            it.x >= splitX &&
            Math.abs(it.y - cagnotteHeader.y) <= 4
        );
        const headerEntries = extractColumnEntries(headerRowLine);
        if (headerEntries.length > 0) {
          parsedCagnotteTotal = headerEntries[0].amount;
        }
      }

      const rightItems = page.items.filter(
        (it) =>
          it.x >= splitX &&
          it.y < cagnotteHeader.y - 4 &&
          it.y > LEGAL_FOOTER_Y
      );
      for (const entry of extractColumnEntries(rightItems)) {
        const key = `${stripAccents(entry.label)}::${entry.amount.toFixed(2)}`;
        if (!seenLoyalty.has(key)) {
          seenLoyalty.add(key);
          loyaltyBreakdown.push(entry);
        }
      }
    }
  }

  return { appliedDiscounts, loyaltyBreakdown, parsedCagnotteTotal };
}

function labelsMatch(itemLabel: string, targetLabel: string): boolean {
  const normItem = stripAccents(itemLabel);
  const normTarget = stripAccents(targetLabel);
  return normItem === normTarget;
}

function labelsPrefixMatch(itemLabel: string, targetLabel: string): boolean {
  const normItem = stripAccents(itemLabel);
  const normTarget = stripAccents(targetLabel);
  if (!normItem || !normTarget) return false;
  return normItem.startsWith(normTarget) || normTarget.startsWith(normItem);
}

/**
 * Parse a Carrefour Drive invoice from an already-extracted PDF document.
 */
export function parseCarrefourDriveFromDocument(
  doc: ExtractedPdfDocument,
  fileName?: string
): ParsedReceipt {
  const storeName = extractStoreName(doc);

  let orderNumber = "";
  let invoiceNumber = "";
  let facturationDate: Date | null = null;
  let commandeDate: Date | null = null;
  let livraisonDate: Date | null = null;

  for (const line of doc.allLines) {
    if (!orderNumber) {
      const m = line.match(/N°\s*de\s*commande\s*:\s*([A-Z0-9-]+)/i);
      if (m) orderNumber = m[1].trim();
    }
    if (!invoiceNumber) {
      const m = line.match(/N°\s*de\s*facture\s*:\s*([A-Z0-9-]+)/i);
      if (m) invoiceNumber = m[1].trim();
    }
    if (!facturationDate) {
      const m = line.match(
        /Date\s+de\s+facturation\s*:\s*(\d{2})\/(\d{2})\/(\d{4})/i
      );
      if (m) {
        facturationDate = new Date(
          Number(m[3]),
          Number(m[2]) - 1,
          Number(m[1]),
          12,
          0,
          0,
          0
        );
      }
    }
    if (!commandeDate) {
      const m = line.match(
        /Date\s+de\s+commande\s*:\s*(\d{2})\/(\d{2})\/(\d{4})/i
      );
      if (m) {
        commandeDate = new Date(
          Number(m[3]),
          Number(m[2]) - 1,
          Number(m[1]),
          12,
          0,
          0,
          0
        );
      }
    }
    if (!livraisonDate) {
      const m = line.match(
        /Date\s+de\s+livraison\s*:\s*(\d{2})\/(\d{2})\/(\d{4})/i
      );
      if (m) {
        livraisonDate = new Date(
          Number(m[3]),
          Number(m[2]) - 1,
          Number(m[1]),
          12,
          0,
          0,
          0
        );
      }
    }
  }

  const purchaseDate =
    facturationDate ?? commandeDate ?? livraisonDate ?? new Date();

  const fallbackHash = createHash("sha256")
    .update(`${storeName}|${orderNumber}|${invoiceNumber}|${doc.allLines.length}`)
    .digest("hex")
    .slice(0, 12);

  const ticketKey = orderNumber || invoiceNumber || fallbackHash;
  const externalId = invoiceNumber
    ? `carrefour-drive-${invoiceNumber}`
    : `carrefour-drive-${ticketKey}`;

  // 1. Extract product rows across billed pages
  const extractedRows = extractDriveTableRows(doc.pages);
  if (extractedRows.length === 0) {
    throw new Error(
      `Aucun article détecté dans la facture Carrefour Drive${
        fileName ? ` (${fileName})` : ""
      }.`
    );
  }

  // 2. Parse recap summary totals & payment methods
  const recapStartIdx = doc.allLines.findIndex((l) => RECAP_MARKER_RE.test(l));
  const summaryLines =
    recapStartIdx >= 0 ? doc.allLines.slice(recapStartIdx) : doc.allLines;

  let totalBeforeDiscount: number | null = null;
  let totalImmediateDiscount = 0;
  let codePromoDiscount = 0;
  let bagRefund = 0;
  let deliveryFee = 0;
  let totalPaid: number | null = null;
  let codePromoCagnotte = 0;
  let inPaymentBlock = false;
  const paymentMethods: string[] = [];

  for (const line of summaryLines) {
    const beforeMatch = line.match(
      /Total\s+panier\s+TTC\s*\(avant\s+remises\)\s+(-?\d+(?:[.,]\d+)?)\s*€?/i
    );
    if (beforeMatch) {
      totalBeforeDiscount = parseNumber(beforeMatch[1]);
      continue;
    }

    const immMatch = line.match(
      /Total\s+TTC\s+remise\s+imm[ée]diate\s+(-?\d+(?:[.,]\d+)?)\s*€?/i
    );
    if (immMatch) {
      totalImmediateDiscount = Math.abs(parseNumber(immMatch[1]));
      continue;
    }

    const codePromoRemiseMatch = line.match(
      /Code\s+Promo\s*-\s*Remise\s+(-?\d+(?:[.,]\d+)?)\s*€?/i
    );
    if (codePromoRemiseMatch) {
      codePromoDiscount = Math.abs(parseNumber(codePromoRemiseMatch[1]));
      continue;
    }

    const bagRefundMatch = line.match(
      /Remboursement\s+sac\(s\)\s+consign[ée]\(s\)\s+(-?\d+(?:[.,]\d+)?)\s*€?/i
    );
    if (bagRefundMatch) {
      bagRefund = Math.abs(parseNumber(bagRefundMatch[1]));
      continue;
    }

    const delivMatch = line.match(
      /Frais\s+de\s+livraison\s+(-?\d+(?:[.,]\d+)?)\s*€?/i
    );
    if (delivMatch) {
      deliveryFee = parseNumber(delivMatch[1]);
      continue;
    }

    const netPaidMatch = line.match(
      /Montant\s+Net\s+pay[ée]\s*\(en\s+euros\)\s+(-?\d+(?:[.,]\d+)?)\s*€?/i
    );
    if (netPaidMatch) {
      totalPaid = parseNumber(netPaidMatch[1]);
      continue;
    }

    const codePromoCagnotteMatch = line.match(
      /Code\s+Promo\s*-\s*Cagnotte\s+(-?\d+(?:[.,]\d+)?)\s*€?/i
    );
    if (codePromoCagnotteMatch) {
      codePromoCagnotte = Math.abs(parseNumber(codePromoCagnotteMatch[1]));
      continue;
    }

    if (/^Pay[ée]\s+par$/i.test(line.trim())) {
      inPaymentBlock = true;
      continue;
    }

    if (inPaymentBlock) {
      if (
        /^Total\b/i.test(line.trim()) ||
        /^Tableau\s+r[ée]capitulatif/i.test(line.trim()) ||
        /^Et\s+un\s+rappel/i.test(line.trim())
      ) {
        inPaymentBlock = false;
      } else {
        const cleanPay = line.replace(/\s+/g, " ").trim();
        if (cleanPay) paymentMethods.push(cleanPay);
      }
    }
  }

  // 3. Parse two-column savings breakdown (applied discounts + cagnotte)
  const { appliedDiscounts, loyaltyBreakdown, parsedCagnotteTotal } =
    extractSavingsBreakdown(doc.pages);

  // 4. Build items with immediate discounts reconciled
  const items: ParsedReceiptItem[] = extractedRows.map((row, idx) => {
    const grossTotal = round2(row.unitPriceTTC * row.qtyDelivered);
    let immediateDiscount = 0;
    let totalPrice = grossTotal;
    let unitPrice = round2(row.unitPriceTTC);

    const hasAppliedMatch = appliedDiscounts.some(
      (d) =>
        labelsMatch(row.rawLabel, d.label) ||
        labelsPrefixMatch(row.rawLabel, d.label)
    );

    if (row.remiseTTC !== null && Math.abs(row.remiseTTC) > 0) {
      immediateDiscount = round2(Math.abs(row.remiseTTC));
      totalPrice = round2(row.montantTTC + immediateDiscount);
    } else if (
      grossTotal > row.montantTTC + 0.01 &&
      (totalImmediateDiscount > 0 || hasAppliedMatch)
    ) {
      immediateDiscount = round2(grossTotal - row.montantTTC);
      totalPrice = grossTotal;
    } else {
      immediateDiscount = 0;
      totalPrice = round2(row.montantTTC);
      unitPrice = round2(row.montantTTC / row.qtyDelivered);
    }

    return {
      lineIndex: idx,
      rawLabel: row.rawLabel,
      normalizedLabel: buildNormalizedLabel(row.rawLabel),
      externalCode: row.ean13,
      vatRate: row.vatRate,
      quantity: round3(row.qtyDelivered),
      unitPrice,
      totalPrice,
      immediateDiscount,
      loyaltyDiscount: 0,
      netTotalPrice: round2(Math.max(0, totalPrice - immediateDiscount)),
      netUnitPrice: round2(
        row.qtyDelivered > 0
          ? Math.max(0, totalPrice - immediateDiscount) / row.qtyDelivered
          : Math.max(0, totalPrice - immediateDiscount)
      ),
      weightKg: null,
      volumeL: null,
      pricePerKgOrL: null,
      netPricePerKgOrL: null,
      unitType: "piece",
    };
  });

  // 5. Distribute right-column cagnotte breakdown across matching items
  for (const loy of loyaltyBreakdown) {
    let matching = items.filter((it) => labelsMatch(it.rawLabel, loy.label));
    if (matching.length === 0) {
      matching = items.filter((it) =>
        labelsPrefixMatch(it.rawLabel, loy.label)
      );
    }
    if (matching.length === 0) continue;

    if (matching.length === 1) {
      matching[0].loyaltyDiscount = round2(
        matching[0].loyaltyDiscount + loy.amount
      );
      continue;
    }

    const totalMatchPrice = matching.reduce((acc, it) => acc + it.totalPrice, 0);
    let distributed = 0;
    for (let i = 0; i < matching.length; i++) {
      const it = matching[i];
      if (i === matching.length - 1) {
        it.loyaltyDiscount = round2(
          it.loyaltyDiscount + round2(loy.amount - distributed)
        );
      } else {
        const share =
          totalMatchPrice > 0
            ? Math.floor(loy.amount * (it.totalPrice / totalMatchPrice) * 100) /
              100
            : Math.floor((loy.amount / matching.length) * 100) / 100;
        it.loyaltyDiscount = round2(it.loyaltyDiscount + share);
        distributed = round2(distributed + share);
      }
    }
  }

  // 6. Prorate any Code Promo - Remise across items via largest-remainder cents
  const paidBeforePromo = round2(
    items.reduce(
      (s, it) => s + Math.max(0, it.totalPrice - it.immediateDiscount),
      0
    )
  );
  if (codePromoDiscount > 0 && paidBeforePromo > 0) {
    const totalCents = Math.round(codePromoDiscount * 100);
    const allocations = items.map((it, idx) => {
      const base = Math.max(0, it.totalPrice - it.immediateDiscount);
      const exact = (totalCents * base) / paidBeforePromo;
      const floor = Math.floor(exact);
      return { idx, floor, frac: exact - floor };
    });
    let remainderCents =
      totalCents - allocations.reduce((s, a) => s + a.floor, 0);
    for (const alloc of [...allocations].sort((a, b) => b.frac - a.frac)) {
      if (remainderCents <= 0) break;
      alloc.floor += 1;
      remainderCents -= 1;
    }
    for (const alloc of allocations) {
      items[alloc.idx].loyaltyDiscount = round2(
        items[alloc.idx].loyaltyDiscount + alloc.floor / 100
      );
    }
  }

  // 7. Compute net prices and package weight/volume metrics
  for (const item of items) {
    item.netTotalPrice = round2(
      Math.max(
        0,
        item.totalPrice - item.immediateDiscount - item.loyaltyDiscount
      )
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

  // 8. Reconcile totals & loyalty
  const itemsSum = round2(items.reduce((s, it) => s + it.totalPrice, 0));
  const itemsImmediateSum = round2(
    items.reduce((s, it) => s + it.immediateDiscount, 0)
  );
  const cagnotteDetailsSum = round2(
    loyaltyBreakdown.reduce((s, l) => s + l.amount, 0)
  );

  const finalTotalBeforeDiscount =
    totalBeforeDiscount !== null ? round2(totalBeforeDiscount) : itemsSum;
  const finalTotalImmediateDiscount =
    totalImmediateDiscount > 0
      ? round2(totalImmediateDiscount)
      : itemsImmediateSum;
  const extraFees = round2(deliveryFee - bagRefund);
  const finalTotalPaid =
    totalPaid !== null
      ? round2(totalPaid)
      : round2(
          finalTotalBeforeDiscount -
            finalTotalImmediateDiscount -
            codePromoDiscount +
            extraFees
        );
  const loyaltyCredited = round2(
    (parsedCagnotteTotal !== null ? parsedCagnotteTotal : cagnotteDetailsSum) +
      codePromoCagnotte
  );

  // 9. Build anonymized summary (never persist customer name, billing address, or client ID)
  const anonymizedSummary = [
    `Facture PDF Carrefour Drive #${ticketKey}${
      invoiceNumber ? ` (${invoiceNumber})` : ""
    }`,
    `Magasin: ${storeName}`,
    `Date: ${purchaseDate.toISOString()}`,
    ...items.map(
      (it) =>
        `- [${it.externalCode ?? "NO-EAN"}] ${it.rawLabel} | ${it.quantity} x ${it.unitPrice.toFixed(
          2
        )}€ -> ${it.netTotalPrice.toFixed(2)}€`
    ),
    `Remises immédiates: -${finalTotalImmediateDiscount.toFixed(
      2
    )}€ | Code promo: -${codePromoDiscount.toFixed(
      2
    )}€ | Frais/Consigne: ${extraFees.toFixed(2)}€ | Cagnotte: ${loyaltyCredited.toFixed(
      2
    )}€ | Total: ${finalTotalPaid.toFixed(2)}€`,
  ].join("\n");

  return {
    retailer: "carrefour",
    externalId,
    ticketKey,
    storeName,
    storeCode: null,
    purchaseDate,
    totalBeforeDiscount: finalTotalBeforeDiscount,
    totalImmediateDiscount: finalTotalImmediateDiscount,
    globalDiscount: round2(codePromoDiscount),
    extraFees,
    totalPaid: finalTotalPaid,
    loyaltyCredited,
    paymentMethod:
      paymentMethods.length > 0
        ? paymentMethods.join(" · ")
        : "Carrefour Drive",
    barcode: null,
    fileName: fileName ?? null,
    rawText: anonymizedSummary,
    items,
  };
}

/**
 * Parse a Carrefour Drive invoice PDF buffer into structured receipt + item records.
 */
export async function parseCarrefourDriveReceiptPdf(
  buffer: Buffer,
  fileName?: string
): Promise<ParsedReceipt> {
  const doc = await extractPdfDocument(buffer);
  return parseCarrefourDriveFromDocument(doc, fileName);
}
