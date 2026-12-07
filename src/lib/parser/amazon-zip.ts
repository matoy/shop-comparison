import { unzipSync } from "fflate";

/**
 * Match Amazon Privacy Central order history CSV files inside an archive or upload.
 */
export function isAmazonOrderHistoryFileName(filePath: string): boolean {
  return /retail\.orderhistory[^/\\]*\.csv$/i.test(filePath.trim());
}

/**
 * Match Amazon Privacy Central item-level returned orders CSV files.
 * Excludes payment-refund files (e.g. Retail.OrdersReturned.Payments.*.csv).
 */
export function isAmazonOrdersReturnedFileName(filePath: string): boolean {
  const normalized = filePath.trim();
  if (/retail\.ordersreturned(?!\.payments)[^/\\]*\.csv$/i.test(normalized)) {
    return true;
  }
  return /(?:^|[/\\])ordersreturned(?!\.payments)[^/\\]*\.csv$/i.test(
    normalized
  );
}

/**
 * Extract only Retail.OrderHistory*.csv and Retail.OrdersReturned*.csv entries
 * from an Amazon GDPR .zip archive without decompressing unrelated files.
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
