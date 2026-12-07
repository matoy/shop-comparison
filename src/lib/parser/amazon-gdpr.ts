import type { ParsedReceipt, ParsedReceiptItem } from "./carrefour-pdf";
import {
  extractAmazonCsvEntriesFromZip,
  isAmazonOrderHistoryFileName,
  isAmazonOrdersReturnedFileName,
} from "./amazon-zip";
import { buildNormalizedLabel, extractPackageMetrics } from "./normalize";

export interface AmazonParseStats {
  filesProcessed: number;
  orderHistoryRows: number;
  returnedRows: number;
  validOrdersCount: number;
  cancelledExcludedCount: number;
  nonEurExcludedCount: number;
  returnedItemsExcludedCount: number;
}

export interface AmazonGdprParseResult {
  receipts: ParsedReceipt[];
  stats: AmazonParseStats;
  warnings: string[];
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round3(n: number): number {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

function normalizeHeaderKey(header: string): string {
  return header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ");
}

function detectDelimiter(text: string): "," | ";" {
  const firstLineEnd = text.search(/\r?\n/);
  const firstLine = firstLineEnd >= 0 ? text.slice(0, firstLineEnd) : text;
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ",") commas++;
      else if (ch === ";") semicolons++;
    }
  }
  return semicolons > commas ? ";" : ",";
}

/**
 * Parse an RFC 4180 CSV string supporting quoted commas, embedded newlines,
 * escaped quotes (""), UTF-8 BOM, and comma/semicolon delimiters.
 */
export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  if (!text.trim()) return [];

  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function buildColumnAccessor(headers: string[]) {
  const indexMap = new Map<string, number>();
  headers.forEach((h, idx) => {
    const key = normalizeHeaderKey(h);
    if (key && !indexMap.has(key)) {
      indexMap.set(key, idx);
    }
  });

  return (row: string[], ...aliases: string[]): string => {
    for (const alias of aliases) {
      const idx = indexMap.get(normalizeHeaderKey(alias));
      if (idx !== undefined && idx < row.length) {
        const val = row[idx]?.trim() ?? "";
        if (
          val !== "" &&
          !/^not available$/i.test(val) &&
          !/^not applicable$/i.test(val) &&
          val !== "N/A"
        ) {
          return val;
        }
      }
    }
    return "";
  };
}

function parseAmount(raw: string): number {
  if (!raw) return 0;
  let cleaned = raw
    .replace(/[€$£\u00A0\s]/g, "")
    .replace(/['’]/g, "")
    .trim();
  if (!cleaned || /^notavailable$/i.test(cleaned)) return 0;

  // Handle both "1,234.56" and "12,34"
  if (cleaned.includes(",") && cleaned.includes(".")) {
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (cleaned.includes(",")) {
    cleaned = cleaned.replace(",", ".");
  }

  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function parseQuantity(raw: string): number {
  const num = parseAmount(raw);
  return num > 0 ? num : 1;
}

function parseAmazonDate(raw: string): Date {
  if (!raw) return new Date();
  const trimmed = raw.trim();

  // ISO-like format: 2026-11-18T14:22:00Z or 2026-11-18 14:22:00 UTC
  const isoCandidate = trimmed
    .replace(/\s+UTC$/i, "Z")
    .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)$/, "$1T$2Z");
  const isoDate = new Date(isoCandidate);
  if (!Number.isNaN(isoDate.getTime())) {
    return isoDate;
  }

  // DD/MM/YYYY [HH:MM[:SS]]
  const frMatch = trimmed.match(
    /^(\d{2})\/(\d{2})\/(\d{4})(?:[\sT]+(\d{2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (frMatch) {
    return new Date(
      Number(frMatch[3]),
      Number(frMatch[2]) - 1,
      Number(frMatch[1]),
      Number(frMatch[4] ?? 12),
      Number(frMatch[5] ?? 0),
      Number(frMatch[6] ?? 0),
      0
    );
  }

  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? new Date() : fallback;
}

function sanitizePaymentMethod(raw: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\b\d{4}\b/g, "")
    .replace(/[-–—•*]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;

  if (/gift\s*(?:card|certificate)|ch[èe]que\s*cadeau/i.test(cleaned)) {
    return "Chèque cadeau Amazon";
  }
  if (/visa|mastercard|amex|american express|cb|carte/i.test(cleaned)) {
    const brand = cleaned.match(/visa|mastercard|amex|american express/i)?.[0];
    return brand ? `Carte ${brand}` : "Carte bancaire";
  }
  if (/sepa|direct\s*debit|pr[ée]l[èe]vement/i.test(cleaned)) {
    return "Prélèvement SEPA";
  }
  return cleaned;
}

function normalizeWebsite(raw: string): string {
  if (!raw) return "Amazon.fr";
  const cleaned = raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").trim();
  if (!cleaned) return "Amazon.fr";
  if (/^amazon\.fr$/i.test(cleaned)) return "Amazon.fr";
  return cleaned;
}

function isCancelledStatus(orderStatus: string, shipmentStatus: string): boolean {
  return (
    /^(?:cancel(?:l?ed)?|annul[ée]e?)$/i.test(orderStatus.trim()) ||
    /^(?:cancel(?:l?ed)?|annul[ée]e?)$/i.test(shipmentStatus.trim())
  );
}

interface ParsedOrderLine {
  orderId: string;
  orderDate: Date;
  storeName: string;
  paymentMethod: string | null;
  asin: string | null;
  rawLabel: string;
  quantity: number;
  unitPriceTTC: number;
  totalPriceTTC: number;
  immediateDiscount: number;
  shippingCharge: number;
  totalOwed: number;
  vatRate: number | null;
}

interface PendingRefundReturn {
  qty: number;
  refundAmount: number;
}

/**
 * Parse Amazon GDPR CSVs or ZIP archives (Order History / Retail.OrderHistory*.csv + optional returns CSVs).
 */
export function parseAmazonGdprFiles(
  files: Array<{ name: string; buffer: Buffer }>
): AmazonGdprParseResult {
  const csvFiles: Array<{ name: string; text: string }> = [];
  const warnings: string[] = [];

  for (const file of files) {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith(".zip")) {
      try {
        const extracted = extractAmazonCsvEntriesFromZip(
          new Uint8Array(file.buffer)
        );
        if (extracted.length === 0) {
          warnings.push(
            `${file.name}: aucun fichier Order History.csv / Retail.OrderHistory*.csv trouvé dans l'archive.`
          );
        }
        for (const entry of extracted) {
          csvFiles.push({
            name: entry.name,
            text: Buffer.from(entry.bytes).toString("utf-8"),
          });
        }
      } catch (err) {
        warnings.push(
          `${file.name}: archive ZIP invalide (${
            err instanceof Error ? err.message : String(err)
          })`
        );
      }
    } else if (lowerName.endsWith(".csv")) {
      csvFiles.push({
        name: file.name,
        text: file.buffer.toString("utf-8"),
      });
    } else {
      warnings.push(
        `${file.name}: format ignoré (utilisez un .zip ou .csv Amazon RGPD).`
      );
    }
  }

  const returnedByOrderAsin = new Map<string, number>();
  const asinReturnsCountByOrder = new Map<string, number>();
  const refundsByOrder = new Map<string, PendingRefundReturn[]>();
  let returnedRowsCount = 0;

  const historyTables: Array<{ name: string; rows: string[][] }> = [];

  for (const csv of csvFiles) {
    const rows = parseCsvRows(csv.text);
    if (rows.length < 2) continue;

    const headers = rows[0];
    const normalizedHeaders = new Set(headers.map(normalizeHeaderKey));
    const hasProductCol =
      normalizedHeaders.has("product name") ||
      normalizedHeaders.has("title") ||
      normalizedHeaders.has("item title");
    const isOrderHistoryByHeaders =
      normalizedHeaders.has("order id") &&
      hasProductCol &&
      (normalizedHeaders.has("unit price") ||
        normalizedHeaders.has("total amount") ||
        normalizedHeaders.has("total owed"));
    const isRefundDetailsFile =
      /(?:^|[/\\])refund\s*details[^/\\]*\.csv$/i.test(csv.name) ||
      (normalizedHeaders.has("order id") &&
        normalizedHeaders.has("refund amount") &&
        normalizedHeaders.has("reversal status") &&
        !hasProductCol);
    const isReturnedFile =
      !isOrderHistoryByHeaders &&
      (isAmazonOrdersReturnedFileName(csv.name) ||
        (normalizedHeaders.has("order id") &&
          (normalizedHeaders.has("quantity returned") ||
            normalizedHeaders.has("return reason") ||
            normalizedHeaders.has("return reason code") ||
            normalizedHeaders.has("reversal status"))));

    if (isRefundDetailsFile) {
      const get = buildColumnAccessor(headers);
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const orderId = get(row, "Order ID");
        if (!orderId) continue;
        const reversalStatus = get(row, "Reversal Status");
        if (reversalStatus && !/completed|final|succeeded/i.test(reversalStatus)) {
          continue;
        }
        const reversalReason = get(row, "Reversal Reason");
        if (reversalReason && !/return/i.test(reversalReason)) {
          continue;
        }
        returnedRowsCount++;
        const retQty = parseQuantity(get(row, "Quantity", "Quantity Returned"));
        const refundAmount = Math.max(0, parseAmount(get(row, "Refund Amount")));
        const list = refundsByOrder.get(orderId) ?? [];
        list.push({ qty: retQty, refundAmount });
        refundsByOrder.set(orderId, list);
      }
      continue;
    }

    if (isReturnedFile) {
      const get = buildColumnAccessor(headers);
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const orderId = get(row, "Order ID");
        if (!orderId) continue;
        returnedRowsCount++;
        const asin = get(row, "ASIN", "Item ASIN").toUpperCase();
        const retQty = parseQuantity(
          get(row, "Quantity Returned", "Returned Quantity", "Quantity")
        );
        if (asin) {
          const key = `${orderId}::${asin}`;
          returnedByOrderAsin.set(
            key,
            (returnedByOrderAsin.get(key) ?? 0) + retQty
          );
          asinReturnsCountByOrder.set(
            orderId,
            (asinReturnsCountByOrder.get(orderId) ?? 0) + 1
          );
        } else {
          const list = refundsByOrder.get(orderId) ?? [];
          list.push({ qty: retQty, refundAmount: 0 });
          refundsByOrder.set(orderId, list);
        }
      }
      continue;
    }

    if (isAmazonOrderHistoryFileName(csv.name) || isOrderHistoryByHeaders) {
      historyTables.push({ name: csv.name, rows });
    }
  }

  if (historyTables.length === 0) {
    throw new Error(
      "Aucun fichier Order History.csv ou Retail.OrderHistory*.csv valide détecté. Vérifiez que votre export correspond bien à l'archive « Vos commandes » d'Amazon."
    );
  }

  let orderHistoryRows = 0;
  let cancelledExcludedCount = 0;
  let nonEurExcludedCount = 0;
  let returnedItemsExcludedCount = 0;

  const cancelledOrderIds = new Set<string>();
  const nonEurOrderIds = new Set<string>();
  const linesByOrder = new Map<string, ParsedOrderLine[]>();

  for (const table of historyTables) {
    const get = buildColumnAccessor(table.rows[0]);

    for (let i = 1; i < table.rows.length; i++) {
      const row = table.rows[i];
      const orderId = get(row, "Order ID");
      const rawLabel = get(row, "Product Name", "Title", "Item Title");
      if (!orderId || !rawLabel) continue;
      orderHistoryRows++;

      const orderStatus = get(row, "Order Status");
      const shipmentStatus = get(row, "Shipment Status");
      if (isCancelledStatus(orderStatus, shipmentStatus)) {
        cancelledOrderIds.add(orderId);
        continue;
      }

      const currency = get(row, "Currency");
      if (currency && currency.toUpperCase() !== "EUR") {
        nonEurOrderIds.add(orderId);
        continue;
      }

      const asinRaw = get(row, "ASIN", "Item ASIN").toUpperCase();
      const asin = asinRaw || null;
      let qty = parseQuantity(
        get(row, "Quantity", "Original Quantity", "Order Quantity")
      );

      // Deduct exact (Order ID, ASIN) returns first
      if (asin) {
        const retKey = `${orderId}::${asin}`;
        const retQty = returnedByOrderAsin.get(retKey) ?? 0;
        if (retQty > 0) {
          const consumed = Math.min(qty, retQty);
          qty -= consumed;
          returnedByOrderAsin.set(retKey, retQty - consumed);
          if (qty <= 0) {
            returnedItemsExcludedCount++;
            continue;
          }
        }
      }

      const rawUnitPrice = parseAmount(get(row, "Unit Price"));
      const rawUnitTax = parseAmount(get(row, "Unit Price Tax"));
      const rawSubtotal = parseAmount(get(row, "Shipment Item Subtotal"));
      const rawSubtotalTax = parseAmount(get(row, "Shipment Item Subtotal Tax"));
      const shippingCharge = Math.max(
        0,
        parseAmount(get(row, "Shipping Charge"))
      );
      const rawDiscount = Math.abs(parseAmount(get(row, "Total Discounts")));
      const totalOwed = Math.max(
        0,
        parseAmount(get(row, "Total Owed", "Total Amount"))
      );

      // Reconcile HT vs TTC on Amazon EU exports
      // Only fall back to Shipment Item Subtotal when both Unit Price and Total Owed/Amount are missing
      const unitCandidateNoTax =
        rawUnitPrice > 0
          ? rawUnitPrice
          : totalOwed === 0 && rawSubtotal > 0
          ? rawSubtotal / qty
          : 0;
      const unitTax =
        rawUnitTax > 0
          ? rawUnitTax
          : rawUnitPrice === 0 && totalOwed === 0 && rawSubtotalTax > 0
          ? rawSubtotalTax / qty
          : 0;
      const unitCandidateWithTax = unitCandidateNoTax + unitTax;

      let unitPriceTTC = unitCandidateWithTax;
      if (totalOwed > 0 && unitTax > 0) {
        const expectedGoodsGross = Math.max(
          0,
          totalOwed - shippingCharge + rawDiscount
        );
        const diffWithTax = Math.abs(
          unitCandidateWithTax * qty - expectedGoodsGross
        );
        const diffWithoutTax = Math.abs(
          unitCandidateNoTax * qty - expectedGoodsGross
        );
        unitPriceTTC =
          diffWithoutTax + 0.02 < diffWithTax
            ? unitCandidateNoTax
            : unitCandidateWithTax;
      }

      if (unitPriceTTC === 0 && totalOwed > 0) {
        unitPriceTTC = Math.max(0, totalOwed - shippingCharge + rawDiscount) / qty;
      }

      const totalPriceTTC = round2(unitPriceTTC * qty);

      // Capture both explicit Total Discounts and unitemized promo/coupon gaps vs Total Owed
      let immediateDiscount = round2(rawDiscount);
      if (totalOwed > 0) {
        const impliedNetGoods = Math.max(0, totalOwed - shippingCharge);
        const impliedGap = round2(totalPriceTTC - impliedNetGoods);
        if (impliedGap > immediateDiscount + 0.01 && impliedGap <= totalPriceTTC) {
          immediateDiscount = impliedGap;
        }
      }
      immediateDiscount = Math.min(totalPriceTTC, Math.max(0, immediateDiscount));

      let vatRate: number | null = null;
      if (unitTax > 0) {
        const baseHT =
          Math.abs(unitPriceTTC - unitCandidateWithTax) < 0.01
            ? unitCandidateNoTax
            : Math.max(0, unitPriceTTC - unitTax);
        if (baseHT > 0) {
          vatRate = round2((unitTax / baseHT) * 100);
        }
      }

      const orderDate = parseAmazonDate(get(row, "Order Date"));
      const storeName = normalizeWebsite(get(row, "Website"));
      const paymentMethod = sanitizePaymentMethod(
        get(row, "Payment Instrument Type", "Payment Method Type")
      );

      const list = linesByOrder.get(orderId) ?? [];
      list.push({
        orderId,
        orderDate,
        storeName,
        paymentMethod,
        asin,
        rawLabel,
        quantity: round3(qty),
        unitPriceTTC: round2(unitPriceTTC),
        totalPriceTTC,
        immediateDiscount,
        shippingCharge: round2(shippingCharge),
        totalOwed: round2(totalOwed),
        vatRate,
      });
      linesByOrder.set(orderId, list);
    }
  }

  // Apply order-level refunds from Refund Details.csv / order-only returns (skipping entries already covered by ASIN returns)
  for (const [orderId, refunds] of refundsByOrder.entries()) {
    const lines = linesByOrder.get(orderId);
    if (!lines || lines.length === 0) continue;

    const alreadyDeductedByAsin = asinReturnsCountByOrder.get(orderId) ?? 0;
    const effectiveRefunds =
      alreadyDeductedByAsin >= refunds.length
        ? []
        : refunds.slice(alreadyDeductedByAsin);

    for (const refund of effectiveRefunds) {
      let targetIdx = -1;
      if (refund.refundAmount > 0) {
        let bestDiff = Infinity;
        for (let idx = 0; idx < lines.length; idx++) {
          const lineNet = Math.max(
            0,
            lines[idx].totalPriceTTC - lines[idx].immediateDiscount
          );
          const diff = Math.abs((lines[idx].totalOwed || lineNet) - refund.refundAmount);
          if (diff <= 0.1 && diff < bestDiff) {
            bestDiff = diff;
            targetIdx = idx;
          }
        }
      }
      if (targetIdx === -1 && lines.length === 1) {
        targetIdx = 0;
      }
      if (targetIdx === -1) continue;

      const line = lines[targetIdx];
      const nextQty = round3(line.quantity - refund.qty);
      if (nextQty <= 0) {
        lines.splice(targetIdx, 1);
        returnedItemsExcludedCount++;
      } else {
        const ratio = nextQty / line.quantity;
        line.quantity = nextQty;
        line.totalPriceTTC = round2(line.unitPriceTTC * nextQty);
        line.immediateDiscount = round2(line.immediateDiscount * ratio);
        line.totalOwed = round2(line.totalOwed * ratio);
      }
    }

    if (lines.length === 0) {
      linesByOrder.delete(orderId);
    }
  }

  cancelledExcludedCount = cancelledOrderIds.size;
  nonEurExcludedCount = nonEurOrderIds.size;

  const receipts: ParsedReceipt[] = [];

  for (const [orderId, lines] of linesByOrder.entries()) {
    if (lines.length === 0) continue;

    const first = lines[0];
    const items: ParsedReceiptItem[] = lines.map((line, index) => {
      const netTotalPrice = round2(
        Math.max(0, line.totalPriceTTC - line.immediateDiscount)
      );
      const netUnitPrice = round2(
        line.quantity > 0 ? netTotalPrice / line.quantity : netTotalPrice
      );

      const pkg = extractPackageMetrics(line.rawLabel, line.quantity);
      const weightKg = pkg.weightKg !== null ? round3(pkg.weightKg) : null;
      const volumeL = pkg.volumeL !== null ? round3(pkg.volumeL) : null;
      const metricAmount = weightKg ?? volumeL;
      const pricePerKgOrL =
        metricAmount && metricAmount > 0
          ? round2(line.totalPriceTTC / metricAmount)
          : null;
      const netPricePerKgOrL =
        metricAmount && metricAmount > 0
          ? round2(netTotalPrice / metricAmount)
          : null;

      return {
        lineIndex: index,
        rawLabel: line.rawLabel,
        normalizedLabel: buildNormalizedLabel(line.rawLabel),
        externalCode: line.asin,
        vatRate: line.vatRate,
        quantity: line.quantity,
        unitPrice: line.unitPriceTTC,
        totalPrice: line.totalPriceTTC,
        immediateDiscount: line.immediateDiscount,
        loyaltyDiscount: 0,
        netTotalPrice,
        netUnitPrice,
        weightKg,
        volumeL,
        pricePerKgOrL,
        netPricePerKgOrL,
        unitType: pkg.unitType,
      };
    });

    const totalBeforeDiscount = round2(
      items.reduce((s, it) => s + it.totalPrice, 0)
    );
    const totalImmediateDiscount = round2(
      items.reduce((s, it) => s + it.immediateDiscount, 0)
    );
    const extraFees = round2(lines.reduce((s, l) => s + l.shippingCharge, 0));
    const computedNetPaid = round2(
      items.reduce((s, it) => s + it.netTotalPrice, 0) + extraFees
    );
    const owedSum = round2(lines.reduce((s, l) => s + l.totalOwed, 0));
    const totalPaid =
      owedSum > 0 && Math.abs(owedSum - computedNetPaid) <= 0.05
        ? owedSum
        : computedNetPaid;

    const paymentMethods = Array.from(
      new Set(lines.map((l) => l.paymentMethod).filter((v): v is string => Boolean(v)))
    );

    const anonymizedSummaryLines = [
      `Commande Amazon #${orderId}`,
      `Boutique: ${first.storeName}`,
      `Date: ${first.orderDate.toISOString()}`,
      ...items.map(
        (it) =>
          `- [${it.externalCode ?? "NO-ASIN"}] ${it.rawLabel} | ${it.quantity} x ${it.unitPrice.toFixed(
            2
          )}€ -> ${it.netTotalPrice.toFixed(2)}€`
      ),
      `Livraison: ${extraFees.toFixed(2)}€ | Remises: -${totalImmediateDiscount.toFixed(
        2
      )}€ | Total: ${totalPaid.toFixed(2)}€`,
    ];

    receipts.push({
      retailer: "amazon",
      externalId: `amazon-${orderId}`,
      ticketKey: orderId,
      storeName: first.storeName,
      storeCode: null,
      purchaseDate: first.orderDate,
      totalBeforeDiscount,
      totalImmediateDiscount,
      globalDiscount: 0,
      extraFees,
      totalPaid,
      loyaltyCredited: 0,
      paymentMethod:
        paymentMethods.length > 0 ? paymentMethods.join(" · ") : "Amazon",
      barcode: null,
      fileName: historyTables.map((t) => t.name).join(", "),
      rawText: anonymizedSummaryLines.join("\n"),
      items,
    });
  }

  receipts.sort((a, b) => b.purchaseDate.getTime() - a.purchaseDate.getTime());

  return {
    receipts,
    stats: {
      filesProcessed: csvFiles.length,
      orderHistoryRows,
      returnedRows: returnedRowsCount,
      validOrdersCount: receipts.length,
      cancelledExcludedCount,
      nonEurExcludedCount,
      returnedItemsExcludedCount,
    },
    warnings,
  };
}
