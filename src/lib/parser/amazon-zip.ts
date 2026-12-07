import { unzipSync } from "fflate";

/**
 * Match Amazon Privacy Central order history CSV files inside an archive or upload.
 * Supports both legacy ("Retail.OrderHistory.*.csv") and 2026 ("Your Amazon Orders/Order History.csv") layouts.
 */
export function isAmazonOrderHistoryFileName(filePath: string): boolean {
  const normalized = filePath.trim();
  if (/retail\.orderhistory[^/\\]*\.csv$/i.test(normalized)) {
    return true;
  }
  return /(?:^|[/\\])order\s*history[^/\\]*\.csv$/i.test(normalized);
}

/**
 * Match Amazon Privacy Central returned-order CSV files.
 * Supports legacy ("Retail.OrdersReturned.*.csv", excluding ".Payments.")
 * and 2026 ("Return Requests.csv", "Refund Details.csv") layouts.
 */
export function isAmazonOrdersReturnedFileName(filePath: string): boolean {
  const normalized = filePath.trim();
  if (/retail\.ordersreturned(?!\.payments)[^/\\]*\.csv$/i.test(normalized)) {
    return true;
  }
  if (
    /(?:^|[/\\])(?:ordersreturned(?!\.payments)|return\s*requests|refund\s*details)[^/\\]*\.csv$/i.test(
      normalized
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Extract only Amazon Order History and Returns CSV entries
 * from an Amazon GDPR .zip archive without decompressing media/unrelated files.
 */
export function extractAmazonCsvEntriesFromZip(
  zipBytes: Uint8Array
): Array<{ name: string; bytes: Uint8Array }> {
  const entries = unzipSync(zipBytes, {
    filter: (file) =>
      isAmazonOrderHistoryFileName(file.name) ||
      isAmazonOrdersReturnedFileName(file.name),
  });

  return Object.entries(entries)
    .filter(([, bytes]) => bytes.byteLength > 0)
    .map(([name, bytes]) => ({
      name: name.split(/[/\\]/).pop() || name,
      bytes,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
