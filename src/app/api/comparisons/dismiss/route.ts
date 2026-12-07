import { NextRequest, NextResponse } from "next/server";
import { isApiRequestAuthenticated } from "@/lib/auth";
import { dismissSuggestion } from "@/lib/db/comparison-service";
import { toRetailer } from "@/lib/db/receipt-service";
import type { Retailer } from "@/lib/parser";

export async function POST(request: NextRequest) {
  if (!isApiRequestAuthenticated(request)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      retailerA?: Retailer;
      labelA?: string;
      retailerB?: Retailer;
      labelB?: string;
      carrefourLabel?: string;
      monoprixLabel?: string;
    };

    const retailerA = body.retailerA ? toRetailer(body.retailerA) : "carrefour";
    const retailerB = body.retailerB ? toRetailer(body.retailerB) : "monoprix";
    const labelA = (body.labelA ?? body.carrefourLabel)?.trim();
    const labelB = (body.labelB ?? body.monoprixLabel)?.trim();
    if (!labelA || !labelB) {
      return NextResponse.json(
        { error: "labelA et labelB sont requis" },
        { status: 400 }
      );
    }

    await dismissSuggestion(retailerA, labelA, retailerB, labelB);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("POST /api/comparisons/dismiss error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Erreur lors du refus de la suggestion",
      },
      { status: 500 }
    );
  }
}
