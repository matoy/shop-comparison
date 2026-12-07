import { NextRequest, NextResponse } from "next/server";
import { isApiRequestAuthenticated } from "@/lib/auth";
import { parseAmazonGdprFiles } from "@/lib/parser";
import {
  insertParsedReceiptIfNew,
  listExistingExternalIds,
  setSyncSetting,
  type UpsertResult,
} from "@/lib/db/receipt-service";

export interface AmazonPreviewItem {
  rawLabel: string;
  externalCode: string | null;
  quantity: number;
  netTotalPrice: number;
  immediateDiscount: number;
}

export interface AmazonPreviewOrder {
  externalId: string;
  ticketKey: string;
  storeName: string;
  purchaseDate: string;
  itemCount: number;
  totalBeforeDiscount: number;
  totalImmediateDiscount: number;
  extraFees: number;
  totalPaid: number;
  alreadyImported: boolean;
  itemsPreview: AmazonPreviewItem[];
}

function parseSinceDateBoundary(raw: string | null): Date | null {
  if (!raw || !raw.trim()) return null;
  const d = new Date(`${raw.trim()}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function POST(request: NextRequest) {
  if (!isApiRequestAuthenticated(request)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const modeRaw = formData.get("mode");
    const mode = modeRaw === "import" ? "import" : "preview";
    const sinceDateStr =
      typeof formData.get("sinceDate") === "string"
        ? (formData.get("sinceDate") as string)
        : null;
    const sinceDate = parseSinceDateBoundary(sinceDateStr);

    let selectedIds: Set<string> | null = null;
    const selectedRaw = formData.get("selectedExternalIds");
    if (typeof selectedRaw === "string" && selectedRaw.trim()) {
      try {
        const parsedIds = JSON.parse(selectedRaw);
        if (Array.isArray(parsedIds)) {
          selectedIds = new Set(
            parsedIds.filter((v): v is string => typeof v === "string")
          );
        }
      } catch {
        return NextResponse.json(
          { error: "Paramètre selectedExternalIds invalide" },
          { status: 400 }
        );
      }
    }

    const allEntries = [
      ...formData.getAll("files"),
      ...formData.getAll("file"),
    ];
    const fileBuffers: Array<{ name: string; buffer: Buffer }> = [];
    for (const entry of allEntries) {
      if (entry instanceof File) {
        const ab = await entry.arrayBuffer();
        fileBuffers.push({
          name: entry.name || "amazon.csv",
          buffer: Buffer.from(ab),
        });
      }
    }

    if (fileBuffers.length === 0) {
      return NextResponse.json(
        { error: "Aucun fichier .zip ou .csv Amazon fourni" },
        { status: 400 }
      );
    }

    const parsed = parseAmazonGdprFiles(fileBuffers);
    const existingIds = await listExistingExternalIds("amazon-");

    const filteredByDate = sinceDate
      ? parsed.receipts.filter(
          (r) => r.purchaseDate.getTime() >= sinceDate.getTime()
        )
      : parsed.receipts;

    if (mode === "preview") {
      const orders: AmazonPreviewOrder[] = filteredByDate.map((r) => ({
        externalId: r.externalId,
        ticketKey: r.ticketKey,
        storeName: r.storeName,
        purchaseDate: r.purchaseDate.toISOString(),
        itemCount: r.items.length,
        totalBeforeDiscount: r.totalBeforeDiscount,
        totalImmediateDiscount: r.totalImmediateDiscount,
        extraFees: r.extraFees,
        totalPaid: r.totalPaid,
        alreadyImported: existingIds.has(r.externalId),
        itemsPreview: r.items.map((it) => ({
          rawLabel: it.rawLabel,
          externalCode: it.externalCode ?? null,
          quantity: it.quantity,
          netTotalPrice: it.netTotalPrice,
          immediateDiscount: it.immediateDiscount,
        })),
      }));

      const alreadyImportedCount = orders.filter((o) => o.alreadyImported).length;
      const newOrdersCount = orders.length - alreadyImportedCount;

      return NextResponse.json({
        ok: true,
        mode: "preview",
        summary: {
          ...parsed.stats,
          totalMatchingOrders: orders.length,
          newOrdersCount,
          alreadyImportedCount,
        },
        orders,
        warnings: parsed.warnings,
      });
    }

    // mode === "import"
    const results: UpsertResult[] = [];
    const errors: string[] = [];

    for (const receipt of filteredByDate) {
      if (selectedIds && !selectedIds.has(receipt.externalId)) {
        continue;
      }
      if (existingIds.has(receipt.externalId)) {
        results.push({
          inserted: false,
          skipped: true,
          retailer: receipt.retailer,
          externalId: receipt.externalId,
          ticketKey: receipt.ticketKey,
          storeName: receipt.storeName,
          totalPaid: receipt.totalPaid,
          itemCount: receipt.items.length,
          receiptId: null,
        });
        continue;
      }

      try {
        const res = await insertParsedReceiptIfNew(receipt, "amazon_gdpr");
        results.push(res);
      } catch (err) {
        errors.push(
          `Commande ${receipt.ticketKey}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
    }

    const insertedCount = results.filter((r) => r.inserted).length;
    const skippedCount = results.filter((r) => r.skipped).length;

    if (insertedCount > 0) {
      await setSyncSetting("last_sync_at", new Date().toISOString());
    }

    return NextResponse.json({
      ok: errors.length === 0 || insertedCount > 0,
      mode: "import",
      insertedCount,
      skippedCount,
      results,
      errors,
      warnings: parsed.warnings,
    });
  } catch (err) {
    console.error("POST /api/receipts/import-amazon error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Erreur lors de l'import Amazon RGPD",
      },
      { status: 400 }
    );
  }
}
