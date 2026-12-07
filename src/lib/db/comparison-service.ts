import { and, asc, eq } from "drizzle-orm";
import { ensureDbInitialized } from "./index";
import {
  dismissedComparisonSuggestions,
  productComparisons,
  productComparisonLinks,
} from "./schema";
import {
  listAggregatedProducts,
  toRetailer,
  type AggregatedProduct,
} from "./receipt-service";
import type { Retailer } from "../parser";
import { extractMatchTokens } from "../parser/normalize";

export const ALL_RETAILERS: readonly Retailer[] = [
  "carrefour",
  "monoprix",
  "amazon",
];

export type CompareMode = "unit" | "per_kg_or_l";
export type DuelWinner =
  | "carrefour"
  | "monoprix"
  | "amazon"
  | "tie"
  | "incomplete";

export interface DuelBasisResult {
  carrefourPrice: number | null;
  monoprixPrice: number | null;
  amazonPrice: number | null;
  prices: Record<Retailer, number | null>;
  unitLabel: string;
  winner: DuelWinner;
  savingsAmount: number | null;
  savingsPct: number | null;
}

export interface ProductComparisonView {
  id: number;
  name: string;
  compareMode: CompareMode;
  notes: string | null;
  carrefourLabels: string[];
  monoprixLabels: string[];
  amazonLabels: string[];
  carrefourProduct: AggregatedProduct | null;
  monoprixProduct: AggregatedProduct | null;
  amazonProduct: AggregatedProduct | null;
  carrefourAllProducts: AggregatedProduct[];
  monoprixAllProducts: AggregatedProduct[];
  amazonAllProducts: AggregatedProduct[];
  net: DuelBasisResult;
  shelf: DuelBasisResult;
}

export interface SuggestedComparisonMatch {
  suggestedName: string;
  recommendedMode: CompareMode;
  score: number;
  sharedTokens: string[];
  retailerA: Retailer;
  retailerB: Retailer;
  productA: AggregatedProduct;
  productB: AggregatedProduct;
  targetComparisonId: number | null;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function canonicalDismissTuple(
  retailerA: Retailer,
  labelA: string,
  retailerB: Retailer,
  labelB: string
): {
  retailerA: Retailer;
  labelA: string;
  retailerB: Retailer;
  labelB: string;
} {
  const cleanA = labelA.trim();
  const cleanB = labelB.trim();
  const left = `${retailerA}::${cleanA}`;
  const right = `${retailerB}::${cleanB}`;
  if (left <= right) {
    return {
      retailerA,
      labelA: cleanA,
      retailerB,
      labelB: cleanB,
    };
  }
  return {
    retailerA: retailerB,
    labelA: cleanB,
    retailerB: retailerA,
    labelB: cleanA,
  };
}

export function canonicalDismissKey(
  retailerA: Retailer,
  labelA: string,
  retailerB: Retailer,
  labelB: string
): string {
  const t = canonicalDismissTuple(retailerA, labelA, retailerB, labelB);
  return `${t.retailerA}::${t.labelA}::${t.retailerB}::${t.labelB}`;
}

function pickRepresentativeProduct(
  linked: AggregatedProduct[]
): AggregatedProduct | null {
  if (linked.length === 0) return null;
  const sorted = [...linked].sort(
    (a, b) =>
      new Date(b.lastPurchaseDate).getTime() -
      new Date(a.lastPurchaseDate).getTime()
  );
  return sorted[0];
}

function extractProductPrice(
  product: AggregatedProduct | null,
  compareMode: CompareMode,
  basis: "net" | "shelf"
): { price: number | null; unitLabel: string } {
  if (!product) return { price: null, unitLabel: "€" };

  if (compareMode === "per_kg_or_l") {
    const perUnit =
      basis === "net"
        ? product.lastNetPricePerKgOrL ?? product.lastPricePerKgOrL
        : product.lastPricePerKgOrL;
    if (perUnit !== null) {
      return {
        price: perUnit,
        unitLabel: product.unitType === "L" ? "€/L" : "€/kg",
      };
    }
  }

  return {
    price: basis === "net" ? product.lastNetUnitPrice : product.lastUnitPrice,
    unitLabel: "€",
  };
}

function evaluateBasis(
  carrefour: AggregatedProduct | null,
  monoprix: AggregatedProduct | null,
  amazon: AggregatedProduct | null,
  compareMode: CompareMode,
  basis: "net" | "shelf"
): DuelBasisResult {
  const cVal = extractProductPrice(carrefour, compareMode, basis);
  const mVal = extractProductPrice(monoprix, compareMode, basis);
  const aVal = extractProductPrice(amazon, compareMode, basis);

  const prices: Record<Retailer, number | null> = {
    carrefour: cVal.price,
    monoprix: mVal.price,
    amazon: aVal.price,
  };

  const unitLabel =
    compareMode === "per_kg_or_l"
      ? [cVal.unitLabel, mVal.unitLabel, aVal.unitLabel].find(
          (u) => u !== "€"
        ) ?? "€"
      : "€";

  const entries = (
    [
      { retailer: "carrefour" as const, price: cVal.price },
      { retailer: "monoprix" as const, price: mVal.price },
      { retailer: "amazon" as const, price: aVal.price },
    ] satisfies Array<{ retailer: Retailer; price: number | null }>
  ).filter((e): e is { retailer: Retailer; price: number } => e.price !== null);

  if (entries.length < 2) {
    return {
      carrefourPrice: cVal.price,
      monoprixPrice: mVal.price,
      amazonPrice: aVal.price,
      prices,
      unitLabel,
      winner: "incomplete",
      savingsAmount: null,
      savingsPct: null,
    };
  }

  const sorted = [...entries].sort((a, b) => a.price - b.price);
  const best = sorted[0];
  const runnerUp = sorted[1];
  const diff = round2(runnerUp.price - best.price);

  if (Math.abs(diff) < 0.01) {
    return {
      carrefourPrice: cVal.price,
      monoprixPrice: mVal.price,
      amazonPrice: aVal.price,
      prices,
      unitLabel,
      winner: "tie",
      savingsAmount: 0,
      savingsPct: 0,
    };
  }

  const pct =
    runnerUp.price > 0 ? Math.round((diff / runnerUp.price) * 1000) / 10 : 0;

  return {
    carrefourPrice: cVal.price,
    monoprixPrice: mVal.price,
    amazonPrice: aVal.price,
    prices,
    unitLabel,
    winner: best.retailer,
    savingsAmount: diff,
    savingsPct: pct,
  };
}

function resolveLinkedProducts(
  labels: string[],
  retailer: Retailer,
  productMap: Map<string, AggregatedProduct>
): AggregatedProduct[] {
  const seenKeys = new Set<string>();
  const result: AggregatedProduct[] = [];
  for (const lbl of labels) {
    const found = productMap.get(`${retailer}::${lbl}`);
    if (found && !seenKeys.has(found.key)) {
      seenKeys.add(found.key);
      result.push(found);
    }
  }
  return result;
}

export async function listComparisonsWithPrices(
  preloadedProducts?: AggregatedProduct[],
  onlyWithProducts = false
): Promise<ProductComparisonView[]> {
  const db = await ensureDbInitialized();
  const products = preloadedProducts ?? (await listAggregatedProducts());

  const productMap = new Map<string, AggregatedProduct>();
  for (const p of products) {
    productMap.set(`${p.retailer}::${p.rawLabel}`, p);
    for (const alt of p.allRawLabels) {
      if (!productMap.has(`${p.retailer}::${alt}`)) {
        productMap.set(`${p.retailer}::${alt}`, p);
      }
    }
  }

  const compRows = await db
    .select()
    .from(productComparisons)
    .orderBy(asc(productComparisons.name));

  const linkRows = await db.select().from(productComparisonLinks);
  const linksByComp = new Map<
    number,
    Array<{ retailer: Retailer; rawLabel: string }>
  >();

  for (const link of linkRows) {
    const list = linksByComp.get(link.comparisonId) ?? [];
    list.push({
      retailer: toRetailer(link.retailer),
      rawLabel: link.rawLabel,
    });
    linksByComp.set(link.comparisonId, list);
  }

  const views = compRows.map((comp) => {
    const compareMode: CompareMode =
      comp.compareMode === "per_kg_or_l" ? "per_kg_or_l" : "unit";
    const links = linksByComp.get(comp.id) ?? [];

    const carrefourLabels = links
      .filter((l) => l.retailer === "carrefour")
      .map((l) => l.rawLabel);
    const monoprixLabels = links
      .filter((l) => l.retailer === "monoprix")
      .map((l) => l.rawLabel);
    const amazonLabels = links
      .filter((l) => l.retailer === "amazon")
      .map((l) => l.rawLabel);

    const carrefourAllProducts = resolveLinkedProducts(
      carrefourLabels,
      "carrefour",
      productMap
    );
    const monoprixAllProducts = resolveLinkedProducts(
      monoprixLabels,
      "monoprix",
      productMap
    );
    const amazonAllProducts = resolveLinkedProducts(
      amazonLabels,
      "amazon",
      productMap
    );

    const carrefourProduct = pickRepresentativeProduct(carrefourAllProducts);
    const monoprixProduct = pickRepresentativeProduct(monoprixAllProducts);
    const amazonProduct = pickRepresentativeProduct(amazonAllProducts);

    return {
      id: comp.id,
      name: comp.name,
      compareMode,
      notes: comp.notes,
      carrefourLabels,
      monoprixLabels,
      amazonLabels,
      carrefourProduct,
      monoprixProduct,
      amazonProduct,
      carrefourAllProducts,
      monoprixAllProducts,
      amazonAllProducts,
      net: evaluateBasis(
        carrefourProduct,
        monoprixProduct,
        amazonProduct,
        compareMode,
        "net"
      ),
      shelf: evaluateBasis(
        carrefourProduct,
        monoprixProduct,
        amazonProduct,
        compareMode,
        "shelf"
      ),
    };
  });

  if (onlyWithProducts) {
    return views.filter(
      (c) =>
        c.carrefourProduct !== null ||
        c.monoprixProduct !== null ||
        c.amazonProduct !== null
    );
  }
  return views;
}

function formatSuggestedName(
  productA: AggregatedProduct,
  productB: AggregatedProduct
): string {
  const preferred =
    productA.retailer === "monoprix"
      ? productA
      : productB.retailer === "monoprix"
      ? productB
      : productA.retailer === "carrefour"
      ? productA
      : productB;
  const raw = (preferred.customName ?? preferred.rawLabel)
    .replace(/\s+/g, " ")
    .trim();
  return raw.length > 72 ? `${raw.slice(0, 69)}...` : raw;
}

/**
 * Compute likely cross-retailer product pairs (CRF<->MNP, CRF<->AMZ, MNP<->AMZ)
 * not yet linked together or dismissed.
 */
export function computeSuggestedMatches(
  products: AggregatedProduct[],
  existingComparisons: ProductComparisonView[],
  dismissedKeys?: Set<string>
): SuggestedComparisonMatch[] {
  const linkedCompIdsByProductKey = new Map<string, number[]>();
  const compRetailersPresent = new Map<number, Set<Retailer>>();

  const prodKeyLookup = new Map<string, string>();
  for (const p of products) {
    prodKeyLookup.set(`${p.retailer}::${p.rawLabel}`, p.key);
    for (const alt of p.allRawLabels) {
      if (!prodKeyLookup.has(`${p.retailer}::${alt}`)) {
        prodKeyLookup.set(`${p.retailer}::${alt}`, p.key);
      }
    }
  }

  for (const comp of existingComparisons) {
    const present = new Set<Retailer>();
    if (comp.carrefourLabels.length > 0) present.add("carrefour");
    if (comp.monoprixLabels.length > 0) present.add("monoprix");
    if (comp.amazonLabels.length > 0) present.add("amazon");
    compRetailersPresent.set(comp.id, present);

    const recordLabels = (retailer: Retailer, labels: string[]) => {
      for (const lbl of labels) {
        const key = prodKeyLookup.get(`${retailer}::${lbl}`) ?? `${retailer}::${lbl}`;
        const list = linkedCompIdsByProductKey.get(key) ?? [];
        if (!list.includes(comp.id)) list.push(comp.id);
        linkedCompIdsByProductKey.set(key, list);
      }
    };
    recordLabels("carrefour", comp.carrefourLabels);
    recordLabels("monoprix", comp.monoprixLabels);
    recordLabels("amazon", comp.amazonLabels);
  }

  const tokenCache = new Map<string, string[]>();
  const getTokens = (p: AggregatedProduct): string[] => {
    let toks = tokenCache.get(p.key);
    if (!toks) {
      toks = extractMatchTokens(p.rawLabel, p.normalizedLabel);
      tokenCache.set(p.key, toks);
    }
    return toks;
  };

  const byRetailer: Record<Retailer, AggregatedProduct[]> = {
    carrefour: products.filter((p) => p.retailer === "carrefour"),
    monoprix: products.filter((p) => p.retailer === "monoprix"),
    amazon: products.filter((p) => p.retailer === "amazon"),
  };

  const pairs: Array<[Retailer, Retailer]> = [
    ["carrefour", "monoprix"],
    ["carrefour", "amazon"],
    ["monoprix", "amazon"],
  ];

  const allCandidates: SuggestedComparisonMatch[] = [];

  for (const [retailerA, retailerB] of pairs) {
    const listA = byRetailer[retailerA];
    const listB = byRetailer[retailerB];
    if (listA.length === 0 || listB.length === 0) continue;

    const includesAmazon = retailerA === "amazon" || retailerB === "amazon";
    const minDice = includesAmazon ? 0.45 : 0.4;

    for (const pA of listA) {
      const aComps = linkedCompIdsByProductKey.get(pA.key) ?? [];
      const aAlreadyHasB = aComps.some((cid) =>
        compRetailersPresent.get(cid)?.has(retailerB)
      );
      if (aAlreadyHasB) continue;

      const aTokens = getTokens(pA);
      if (aTokens.length === 0) continue;
      const aSet = new Set(aTokens);

      let best: SuggestedComparisonMatch | null = null;

      for (const pB of listB) {
        const bComps = linkedCompIdsByProductKey.get(pB.key) ?? [];
        const bAlreadyHasA = bComps.some((cid) =>
          compRetailersPresent.get(cid)?.has(retailerA)
        );
        if (bAlreadyHasA) continue;

        // If both belong to existing (different) comparisons, skip automatic merge ambiguity
        if (aComps.length > 0 && bComps.length > 0) continue;

        if (
          dismissedKeys &&
          (dismissedKeys.has(
            canonicalDismissKey(retailerA, pA.rawLabel, retailerB, pB.rawLabel)
          ) ||
            pA.allRawLabels.some((la) =>
              pB.allRawLabels.some((lb) =>
                dismissedKeys.has(
                  canonicalDismissKey(retailerA, la, retailerB, lb)
                )
              )
            ))
        ) {
          continue;
        }

        const bTokens = getTokens(pB);
        if (bTokens.length === 0) continue;

        const shared = bTokens.filter((t) => aSet.has(t));
        if (shared.length === 0) continue;

        const dice = (2 * shared.length) / (aTokens.length + bTokens.length);
        const score = shared.length + dice;

        if (shared.length < 2 && dice < minDice) continue;

        const bothHaveWeight =
          pA.lastPricePerKgOrL !== null &&
          pB.lastPricePerKgOrL !== null &&
          pA.unitType === pB.unitType;

        const recommendedMode: CompareMode = bothHaveWeight
          ? "per_kg_or_l"
          : "unit";

        const targetComparisonId =
          aComps.length === 1
            ? aComps[0]
            : bComps.length === 1
            ? bComps[0]
            : null;

        if (!best || score > best.score) {
          best = {
            suggestedName: formatSuggestedName(pA, pB),
            recommendedMode,
            score: Math.round(score * 100) / 100,
            sharedTokens: shared,
            retailerA,
            retailerB,
            productA: pA,
            productB: pB,
            targetComparisonId,
          };
        }
      }

      if (best) {
        allCandidates.push(best);
      }
    }
  }

  // Deduplicate if multiple products on one side target the same product on the other within a retailer pair
  const seenSideTargets = new Set<string>();
  const deduped: SuggestedComparisonMatch[] = [];
  for (const cand of allCandidates.sort((a, b) => b.score - a.score)) {
    const pairTargetKey = `${cand.retailerA}::${cand.retailerB}::${cand.productB.key}`;
    if (seenSideTargets.has(pairTargetKey)) continue;
    seenSideTargets.add(pairTargetKey);
    deduped.push(cand);
  }

  return deduped.slice(0, 20);
}

export async function createComparison(input: {
  name: string;
  compareMode?: CompareMode;
  notes?: string | null;
  carrefourLabels?: string[];
  monoprixLabels?: string[];
  amazonLabels?: string[];
}): Promise<number> {
  const db = await ensureDbInitialized();
  const compareMode: CompareMode =
    input.compareMode === "per_kg_or_l" ? "per_kg_or_l" : "unit";

  const inserted = await db
    .insert(productComparisons)
    .values({
      name: input.name.trim(),
      compareMode,
      notes: input.notes?.trim() || null,
    })
    .returning({ id: productComparisons.id });

  const comparisonId = inserted[0].id;
  const links: Array<{
    comparisonId: number;
    retailer: Retailer;
    rawLabel: string;
  }> = [];

  for (const lbl of new Set((input.carrefourLabels ?? []).map((s) => s.trim()).filter(Boolean))) {
    links.push({ comparisonId, retailer: "carrefour", rawLabel: lbl });
  }
  for (const lbl of new Set((input.monoprixLabels ?? []).map((s) => s.trim()).filter(Boolean))) {
    links.push({ comparisonId, retailer: "monoprix", rawLabel: lbl });
  }
  for (const lbl of new Set((input.amazonLabels ?? []).map((s) => s.trim()).filter(Boolean))) {
    links.push({ comparisonId, retailer: "amazon", rawLabel: lbl });
  }

  if (links.length > 0) {
    await db.insert(productComparisonLinks).values(links).onConflictDoNothing();
  }

  return comparisonId;
}

export async function updateComparison(
  id: number,
  input: {
    name?: string;
    compareMode?: CompareMode;
    notes?: string | null;
    carrefourLabels?: string[];
    monoprixLabels?: string[];
    amazonLabels?: string[];
  }
): Promise<boolean> {
  const db = await ensureDbInitialized();

  const existing = await db
    .select({ id: productComparisons.id })
    .from(productComparisons)
    .where(eq(productComparisons.id, id))
    .limit(1);

  if (existing.length === 0) return false;

  const updates: {
    name?: string;
    compareMode?: string;
    notes?: string | null;
    updatedAt: Date;
  } = { updatedAt: new Date() };

  if (input.name !== undefined && input.name.trim()) {
    updates.name = input.name.trim();
  }
  if (input.compareMode !== undefined) {
    updates.compareMode =
      input.compareMode === "per_kg_or_l" ? "per_kg_or_l" : "unit";
  }
  if (input.notes !== undefined) {
    updates.notes = input.notes?.trim() || null;
  }

  await db
    .update(productComparisons)
    .set(updates)
    .where(eq(productComparisons.id, id));

  if (
    input.carrefourLabels !== undefined ||
    input.monoprixLabels !== undefined ||
    input.amazonLabels !== undefined
  ) {
    const existingLinks = await db
      .select()
      .from(productComparisonLinks)
      .where(eq(productComparisonLinks.comparisonId, id));

    const nextCarrefour =
      input.carrefourLabels ??
      existingLinks
        .filter((l) => l.retailer === "carrefour")
        .map((l) => l.rawLabel);
    const nextMonoprix =
      input.monoprixLabels ??
      existingLinks
        .filter((l) => l.retailer === "monoprix")
        .map((l) => l.rawLabel);
    const nextAmazon =
      input.amazonLabels ??
      existingLinks
        .filter((l) => l.retailer === "amazon")
        .map((l) => l.rawLabel);

    await db
      .delete(productComparisonLinks)
      .where(eq(productComparisonLinks.comparisonId, id));

    const newLinks: Array<{
      comparisonId: number;
      retailer: Retailer;
      rawLabel: string;
    }> = [];
    for (const lbl of new Set(nextCarrefour.map((s) => s.trim()).filter(Boolean))) {
      newLinks.push({ comparisonId: id, retailer: "carrefour", rawLabel: lbl });
    }
    for (const lbl of new Set(nextMonoprix.map((s) => s.trim()).filter(Boolean))) {
      newLinks.push({ comparisonId: id, retailer: "monoprix", rawLabel: lbl });
    }
    for (const lbl of new Set(nextAmazon.map((s) => s.trim()).filter(Boolean))) {
      newLinks.push({ comparisonId: id, retailer: "amazon", rawLabel: lbl });
    }

    if (newLinks.length > 0) {
      await db
        .insert(productComparisonLinks)
        .values(newLinks)
        .onConflictDoNothing();
    }
  }

  return true;
}

export async function deleteComparison(id: number): Promise<boolean> {
  const db = await ensureDbInitialized();
  const deleted = await db
    .delete(productComparisons)
    .where(eq(productComparisons.id, id))
    .returning({ id: productComparisons.id });
  return deleted.length > 0;
}

export async function listDismissedSuggestionKeys(): Promise<Set<string>> {
  const db = await ensureDbInitialized();
  const rows = await db.select().from(dismissedComparisonSuggestions);
  return new Set(
    rows.map((r) =>
      canonicalDismissKey(
        toRetailer(r.retailerA),
        r.carrefourLabel,
        toRetailer(r.retailerB),
        r.monoprixLabel
      )
    )
  );
}

export async function dismissSuggestion(
  retailerA: Retailer,
  labelA: string,
  retailerB: Retailer,
  labelB: string
): Promise<void> {
  const db = await ensureDbInitialized();
  const t = canonicalDismissTuple(retailerA, labelA, retailerB, labelB);
  await db
    .insert(dismissedComparisonSuggestions)
    .values({
      retailerA: t.retailerA,
      carrefourLabel: t.labelA,
      retailerB: t.retailerB,
      monoprixLabel: t.labelB,
    })
    .onConflictDoNothing();
}

export async function undismissSuggestion(
  retailerA: Retailer,
  labelA: string,
  retailerB: Retailer,
  labelB: string
): Promise<void> {
  const db = await ensureDbInitialized();
  const t = canonicalDismissTuple(retailerA, labelA, retailerB, labelB);
  await db
    .delete(dismissedComparisonSuggestions)
    .where(
      and(
        eq(dismissedComparisonSuggestions.retailerA, t.retailerA),
        eq(dismissedComparisonSuggestions.carrefourLabel, t.labelA),
        eq(dismissedComparisonSuggestions.retailerB, t.retailerB),
        eq(dismissedComparisonSuggestions.monoprixLabel, t.labelB)
      )
    );
}
