"use client";

import { useState, useMemo, useEffect } from "react";
import {
  Plus,
  Sparkles,
  Scale,
  Trash2,
  Pencil,
  Check,
  X,
  Search,
  ArrowRightLeft,
  Trophy,
  ExternalLink,
} from "lucide-react";
import type { AggregatedProduct } from "@/lib/db/receipt-service";
import type {
  CompareMode,
  ProductComparisonView,
  SuggestedComparisonMatch,
} from "@/lib/db/comparison-service";
import type { Retailer } from "@/lib/parser";
import { stripAccents } from "@/lib/parser/normalize";

interface DuelComparisonTabProps {
  comparisons: ProductComparisonView[];
  suggestions: SuggestedComparisonMatch[];
  products: AggregatedProduct[];
  compareBasis: "net" | "shelf";
  onChangeCompareBasis: (basis: "net" | "shelf") => void;
  preselectedProduct?: AggregatedProduct | null;
  onClearPreselected?: () => void;
  onComparisonsChanged: () => void;
}

type WinnerFilter = "all" | "carrefour" | "monoprix" | "amazon" | "incomplete";
type DuelSort = "savings_pct" | "savings_abs" | "name";

const RETAILER_META: Record<
  Retailer,
  {
    short: string;
    name: string;
    badgeClass: string;
    cardWinnerClass: string;
    titleClass: string;
    pillWinnerClass: string;
    pickerBorderClass: string;
    pickerCheckedClass: string;
    subtextClass: string;
  }
> = {
  carrefour: {
    short: "CRF",
    name: "Carrefour",
    badgeClass: "bg-blue-100 text-blue-800",
    cardWinnerClass: "bg-blue-50/80 border-blue-300",
    titleClass: "text-blue-800",
    pillWinnerClass: "bg-blue-600 text-white",
    pickerBorderClass: "border-blue-200 bg-blue-50/30",
    pickerCheckedClass: "bg-blue-100 border-blue-300 text-blue-950",
    subtextClass: "text-blue-700",
  },
  monoprix: {
    short: "MNP",
    name: "Monoprix",
    badgeClass: "bg-rose-100 text-rose-800",
    cardWinnerClass: "bg-rose-50/80 border-rose-300",
    titleClass: "text-rose-800",
    pillWinnerClass: "bg-rose-600 text-white",
    pickerBorderClass: "border-rose-200 bg-rose-50/30",
    pickerCheckedClass: "bg-rose-100 border-rose-300 text-rose-950",
    subtextClass: "text-rose-700",
  },
  amazon: {
    short: "AMZ",
    name: "Amazon",
    badgeClass: "bg-amber-100 text-amber-900",
    cardWinnerClass: "bg-amber-50/80 border-amber-300",
    titleClass: "text-amber-900",
    pillWinnerClass: "bg-amber-600 text-white",
    pickerBorderClass: "border-amber-200 bg-amber-50/30",
    pickerCheckedClass: "bg-amber-100 border-amber-300 text-amber-950",
    subtextClass: "text-amber-800",
  },
};

function formatSuggestionPrice(
  product: AggregatedProduct,
  mode: CompareMode
): string {
  if (mode === "per_kg_or_l" && product.lastNetPricePerKgOrL !== null) {
    return `${product.lastNetPricePerKgOrL.toFixed(2)} €/${
      product.unitType === "L" ? "L" : "kg"
    }`;
  }
  return `${product.lastNetUnitPrice.toFixed(2)} €`;
}

export function DuelComparisonTab({
  comparisons,
  suggestions,
  products,
  compareBasis,
  onChangeCompareBasis,
  preselectedProduct,
  onClearPreselected,
  onComparisonsChanged,
}: DuelComparisonTabProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [winnerFilter, setWinnerFilter] = useState<WinnerFilter>("all");
  const [duelSort, setDuelSort] = useState<DuelSort>("savings_pct");

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [duelName, setDuelName] = useState("");
  const [duelMode, setDuelMode] = useState<CompareMode>("unit");
  const [carrefourSearch, setCarrefourSearch] = useState("");
  const [monoprixSearch, setMonoprixSearch] = useState("");
  const [amazonSearch, setAmazonSearch] = useState("");
  const [selectedCarrefour, setSelectedCarrefour] = useState<string[]>([]);
  const [selectedMonoprix, setSelectedMonoprix] = useState<string[]>([]);
  const [selectedAmazon, setSelectedAmazon] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);

  const carrefourProducts = useMemo(
    () => products.filter((p) => p.retailer === "carrefour"),
    [products]
  );
  const monoprixProducts = useMemo(
    () => products.filter((p) => p.retailer === "monoprix"),
    [products]
  );
  const amazonProducts = useMemo(
    () => products.filter((p) => p.retailer === "amazon"),
    [products]
  );

  // Open creator automatically if user clicked "Duel" from Catalog
  useEffect(() => {
    if (!preselectedProduct) return;
    setEditingId(null);
    setDuelName(preselectedProduct.customName ?? preselectedProduct.rawLabel);
    setDuelMode(
      preselectedProduct.lastPricePerKgOrL !== null ? "per_kg_or_l" : "unit"
    );
    const seedQuery = preselectedProduct.rawLabel
      .split(" ")
      .slice(0, 2)
      .join(" ");

    setSelectedCarrefour(
      preselectedProduct.retailer === "carrefour"
        ? [preselectedProduct.rawLabel]
        : []
    );
    setSelectedMonoprix(
      preselectedProduct.retailer === "monoprix"
        ? [preselectedProduct.rawLabel]
        : []
    );
    setSelectedAmazon(
      preselectedProduct.retailer === "amazon"
        ? [preselectedProduct.rawLabel]
        : []
    );

    setCarrefourSearch(
      preselectedProduct.retailer === "carrefour" ? "" : seedQuery
    );
    setMonoprixSearch(
      preselectedProduct.retailer === "monoprix" ? "" : seedQuery
    );
    setAmazonSearch(
      preselectedProduct.retailer === "amazon" ? "" : seedQuery
    );

    setModalOpen(true);
    onClearPreselected?.();
  }, [preselectedProduct, onClearPreselected]);

  function openNewDuelModal() {
    setEditingId(null);
    setDuelName("");
    setDuelMode("unit");
    setSelectedCarrefour([]);
    setSelectedMonoprix([]);
    setSelectedAmazon([]);
    setCarrefourSearch("");
    setMonoprixSearch("");
    setAmazonSearch("");
    setModalOpen(true);
  }

  function openEditDuelModal(comp: ProductComparisonView) {
    setEditingId(comp.id);
    setDuelName(comp.name);
    setDuelMode(comp.compareMode);
    setSelectedCarrefour(comp.carrefourLabels);
    setSelectedMonoprix(comp.monoprixLabels);
    setSelectedAmazon(comp.amazonLabels);
    setCarrefourSearch("");
    setMonoprixSearch("");
    setAmazonSearch("");
    setModalOpen(true);
  }

  async function handleSaveDuel() {
    if (
      !duelName.trim() ||
      (selectedCarrefour.length === 0 &&
        selectedMonoprix.length === 0 &&
        selectedAmazon.length === 0)
    ) {
      return;
    }
    setSaving(true);
    try {
      const url =
        editingId !== null
          ? `/api/comparisons/${editingId}`
          : "/api/comparisons";
      const method = editingId !== null ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: duelName.trim(),
          compareMode: duelMode,
          carrefourLabels: selectedCarrefour,
          monoprixLabels: selectedMonoprix,
          amazonLabels: selectedAmazon,
        }),
      });
      if (res.ok) {
        setModalOpen(false);
        onComparisonsChanged();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleAcceptSuggestion(s: SuggestedComparisonMatch) {
    const key = `${s.retailerA}:${s.productA.rawLabel}::${s.retailerB}:${s.productB.rawLabel}`;
    setBusyKey(key);
    try {
      if (s.targetComparisonId !== null) {
        const existing = comparisons.find(
          (c) => c.id === s.targetComparisonId
        );
        if (existing) {
          const nextCarrefour = new Set(existing.carrefourLabels);
          const nextMonoprix = new Set(existing.monoprixLabels);
          const nextAmazon = new Set(existing.amazonLabels);
          for (const item of [
            { r: s.retailerA, l: s.productA.rawLabel },
            { r: s.retailerB, l: s.productB.rawLabel },
          ]) {
            if (item.r === "carrefour") nextCarrefour.add(item.l);
            else if (item.r === "monoprix") nextMonoprix.add(item.l);
            else nextAmazon.add(item.l);
          }

          const res = await fetch(`/api/comparisons/${existing.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              carrefourLabels: Array.from(nextCarrefour),
              monoprixLabels: Array.from(nextMonoprix),
              amazonLabels: Array.from(nextAmazon),
            }),
          });
          if (res.ok) {
            onComparisonsChanged();
          }
          return;
        }
      }

      const carrefourLabels: string[] = [];
      const monoprixLabels: string[] = [];
      const amazonLabels: string[] = [];
      for (const item of [
        { r: s.retailerA, l: s.productA.rawLabel },
        { r: s.retailerB, l: s.productB.rawLabel },
      ]) {
        if (item.r === "carrefour") carrefourLabels.push(item.l);
        else if (item.r === "monoprix") monoprixLabels.push(item.l);
        else amazonLabels.push(item.l);
      }

      const res = await fetch("/api/comparisons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: s.suggestedName,
          compareMode: s.recommendedMode,
          carrefourLabels,
          monoprixLabels,
          amazonLabels,
        }),
      });
      if (res.ok) {
        onComparisonsChanged();
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDismissSuggestion(s: SuggestedComparisonMatch) {
    const key = `${s.retailerA}:${s.productA.rawLabel}::${s.retailerB}:${s.productB.rawLabel}`;
    setBusyKey(key);
    try {
      const res = await fetch("/api/comparisons/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          retailerA: s.retailerA,
          labelA: s.productA.rawLabel,
          retailerB: s.retailerB,
          labelB: s.productB.rawLabel,
        }),
      });
      if (res.ok) {
        onComparisonsChanged();
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleMode(comp: ProductComparisonView) {
    const nextMode: CompareMode =
      comp.compareMode === "unit" ? "per_kg_or_l" : "unit";
    setBusyKey(`mode-${comp.id}`);
    try {
      const res = await fetch(`/api/comparisons/${comp.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ compareMode: nextMode }),
      });
      if (res.ok) {
        onComparisonsChanged();
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDeleteDuel(id: number) {
    setBusyKey(`del-${id}`);
    try {
      const res = await fetch(`/api/comparisons/${id}`, { method: "DELETE" });
      if (res.ok) {
        onComparisonsChanged();
      }
    } finally {
      setBusyKey(null);
    }
  }

  const summary = useMemo(() => {
    let carrefourWins = 0;
    let monoprixWins = 0;
    let amazonWins = 0;
    let ties = 0;
    let totalCarrefourBasket = 0;
    let totalMonoprixBasket = 0;
    let totalAmazonBasket = 0;
    let totalBestBasket = 0;
    let totalWorstBasket = 0;

    for (const c of comparisons) {
      const res = compareBasis === "net" ? c.net : c.shelf;
      if (res.winner === "carrefour") carrefourWins++;
      else if (res.winner === "monoprix") monoprixWins++;
      else if (res.winner === "amazon") amazonWins++;
      else if (res.winner === "tie") ties++;

      if (res.carrefourPrice !== null) {
        totalCarrefourBasket += res.carrefourPrice;
      }
      if (res.monoprixPrice !== null) {
        totalMonoprixBasket += res.monoprixPrice;
      }
      if (res.amazonPrice !== null) {
        totalAmazonBasket += res.amazonPrice;
      }

      const activePrices = [
        res.carrefourPrice,
        res.monoprixPrice,
        res.amazonPrice,
      ].filter((p): p is number => p !== null);
      if (activePrices.length >= 2) {
        totalBestBasket += Math.min(...activePrices);
        totalWorstBasket += Math.max(...activePrices);
      }
    }

    const totalPotentialSavedVsWorst = totalWorstBasket - totalBestBasket;

    return {
      carrefourWins,
      monoprixWins,
      amazonWins,
      ties,
      totalCarrefourBasket: Math.round(totalCarrefourBasket * 100) / 100,
      totalMonoprixBasket: Math.round(totalMonoprixBasket * 100) / 100,
      totalAmazonBasket: Math.round(totalAmazonBasket * 100) / 100,
      totalBestBasket: Math.round(totalBestBasket * 100) / 100,
      totalPotentialSavedVsWorst:
        Math.round(totalPotentialSavedVsWorst * 100) / 100,
    };
  }, [comparisons, compareBasis]);

  const filteredComparisons = useMemo(() => {
    const tokens = stripAccents(searchQuery)
      .split(" ")
      .filter((t) => t.length > 0);

    const list = comparisons.filter((c) => {
      if (tokens.length > 0) {
        const hay = stripAccents(
          `${c.name} ${c.carrefourLabels.join(" ")} ${c.monoprixLabels.join(
            " "
          )} ${c.amazonLabels.join(" ")}`
        );
        if (!tokens.every((t) => hay.includes(t))) return false;
      }

      const res = compareBasis === "net" ? c.net : c.shelf;
      if (winnerFilter !== "all" && res.winner !== winnerFilter) return false;
      return true;
    });

    list.sort((a, b) => {
      const ra = compareBasis === "net" ? a.net : a.shelf;
      const rb = compareBasis === "net" ? b.net : b.shelf;
      if (duelSort === "savings_pct") {
        return (rb.savingsPct ?? -1) - (ra.savingsPct ?? -1);
      }
      if (duelSort === "savings_abs") {
        return (rb.savingsAmount ?? -1) - (ra.savingsAmount ?? -1);
      }
      return a.name.localeCompare(b.name, "fr");
    });

    return list;
  }, [comparisons, searchQuery, winnerFilter, duelSort, compareBasis]);

  const filteredCarrefourPicker = useMemo(() => {
    const tokens = stripAccents(carrefourSearch).split(" ").filter(Boolean);
    return carrefourProducts.filter((p) => {
      if (tokens.length === 0) return true;
      const hay = stripAccents(`${p.rawLabel} ${p.normalizedLabel}`);
      return tokens.every((t) => hay.includes(t));
    });
  }, [carrefourProducts, carrefourSearch]);

  const filteredMonoprixPicker = useMemo(() => {
    const tokens = stripAccents(monoprixSearch).split(" ").filter(Boolean);
    return monoprixProducts.filter((p) => {
      if (tokens.length === 0) return true;
      const hay = stripAccents(`${p.rawLabel} ${p.normalizedLabel}`);
      return tokens.every((t) => hay.includes(t));
    });
  }, [monoprixProducts, monoprixSearch]);

  const filteredAmazonPicker = useMemo(() => {
    const tokens = stripAccents(amazonSearch).split(" ").filter(Boolean);
    return amazonProducts.filter((p) => {
      if (tokens.length === 0) return true;
      const hay = stripAccents(
        `${p.externalCode ?? ""} ${p.rawLabel} ${p.normalizedLabel}`
      );
      return tokens.every((t) => hay.includes(t));
    });
  }, [amazonProducts, amazonSearch]);

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Scoreboard — 2 cols on mobile, 4 cols on desktop */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-4">
        <div className="bg-white rounded-xl sm:rounded-2xl border border-blue-200 p-2.5 sm:p-4 shadow-2xs flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] sm:text-xs font-semibold text-blue-700 uppercase truncate">
              Carrefour
            </div>
            <div className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 sm:mt-1">
              {summary.carrefourWins}{" "}
              <span className="text-[11px] sm:text-sm font-medium text-slate-500">
                art.
              </span>
            </div>
            <div className="text-[11px] sm:text-xs text-slate-500 truncate">
              Cumul : <strong>{summary.totalCarrefourBasket.toFixed(2)} €</strong>
            </div>
          </div>
          <div className="hidden sm:flex h-10 w-10 rounded-xl bg-blue-50 text-blue-600 items-center justify-center shrink-0">
            <Trophy className="h-5 w-5" />
          </div>
        </div>

        <div className="bg-white rounded-xl sm:rounded-2xl border border-rose-200 p-2.5 sm:p-4 shadow-2xs flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] sm:text-xs font-semibold text-rose-700 uppercase truncate">
              Monoprix
            </div>
            <div className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 sm:mt-1">
              {summary.monoprixWins}{" "}
              <span className="text-[11px] sm:text-sm font-medium text-slate-500">
                art.
              </span>
            </div>
            <div className="text-[11px] sm:text-xs text-slate-500 truncate">
              Cumul : <strong>{summary.totalMonoprixBasket.toFixed(2)} €</strong>
            </div>
          </div>
          <div className="hidden sm:flex h-10 w-10 rounded-xl bg-rose-50 text-rose-600 items-center justify-center shrink-0">
            <Trophy className="h-5 w-5" />
          </div>
        </div>

        <div className="bg-white rounded-xl sm:rounded-2xl border border-amber-200 p-2.5 sm:p-4 shadow-2xs flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] sm:text-xs font-semibold text-amber-800 uppercase truncate">
              Amazon
            </div>
            <div className="text-base sm:text-2xl font-bold text-slate-900 mt-0.5 sm:mt-1">
              {summary.amazonWins}{" "}
              <span className="text-[11px] sm:text-sm font-medium text-slate-500">
                art.
              </span>
            </div>
            <div className="text-[11px] sm:text-xs text-slate-500 truncate">
              Cumul : <strong>{summary.totalAmazonBasket.toFixed(2)} €</strong>
            </div>
          </div>
          <div className="hidden sm:flex h-10 w-10 rounded-xl bg-amber-50 text-amber-700 items-center justify-center shrink-0">
            <Trophy className="h-5 w-5" />
          </div>
        </div>

        <div className="bg-gradient-to-br from-emerald-50 to-white rounded-xl sm:rounded-2xl border border-emerald-200 p-2.5 sm:p-4 shadow-2xs flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] sm:text-xs font-semibold text-emerald-800 uppercase truncate">
              Panier optimal
            </div>
            <div className="text-base sm:text-2xl font-bold text-emerald-700 mt-0.5 sm:mt-1">
              {summary.totalBestBasket.toFixed(2)} €
            </div>
            <div className="text-[11px] sm:text-xs text-emerald-700 truncate">
              {summary.totalPotentialSavedVsWorst > 0 ? (
                <>-{summary.totalPotentialSavedVsWorst.toFixed(2)} € vs max</>
              ) : (
                <span>Créez des duels</span>
              )}
            </div>
          </div>
          <div className="hidden sm:flex h-10 w-10 rounded-xl bg-emerald-100 text-emerald-700 items-center justify-center shrink-0">
            <ArrowRightLeft className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3 sm:p-4 shadow-2xs space-y-2.5 sm:space-y-3">
        <div className="flex flex-col md:flex-row gap-2.5 sm:gap-3 items-stretch md:items-center justify-between">
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtrer vos comparaisons (sucrine, lait, café...)"
              className="w-full pl-10 pr-9 py-2 rounded-xl border border-slate-300 text-base sm:text-sm focus:border-blue-500 outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <select
              value={duelSort}
              onChange={(e) => setDuelSort(e.target.value as DuelSort)}
              className="flex-1 sm:flex-none px-3 py-2 rounded-xl border border-slate-300 text-base sm:text-sm bg-white text-slate-700 outline-none"
            >
              <option value="savings_pct">Tri : Plus gros écart %</option>
              <option value="savings_abs">Tri : Plus grosse économie €</option>
              <option value="name">Tri : Nom A-Z</option>
            </select>

            <div className="inline-flex rounded-xl border border-slate-300 p-0.5 bg-slate-50 text-xs font-medium shrink-0">
              <button
                type="button"
                onClick={() => onChangeCompareBasis("net")}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition ${
                  compareBasis === "net"
                    ? "bg-emerald-600 text-white"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <span className="sm:hidden">Net</span>
                <span className="hidden sm:inline">
                  Prix net (remises incl.)
                </span>
              </button>
              <button
                type="button"
                onClick={() => onChangeCompareBasis("shelf")}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer transition ${
                  compareBasis === "shelf"
                    ? "bg-slate-800 text-white"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Affiché
              </button>
            </div>

            <button
              type="button"
              onClick={openNewDuelModal}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>Créer un duel</span>
            </button>
          </div>
        </div>

        <div className="flex overflow-x-auto no-scrollbar flex-nowrap sm:flex-wrap items-center gap-1.5 text-xs -mx-1 px-1 pb-0.5">
          {(
            [
              ["all", `Tous (${comparisons.length})`],
              ["carrefour", `Carrefour (${summary.carrefourWins})`],
              ["monoprix", `Monoprix (${summary.monoprixWins})`],
              ["amazon", `Amazon (${summary.amazonWins})`],
              ["incomplete", "À compléter"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setWinnerFilter(key)}
              className={`px-3 py-1.5 rounded-full font-medium cursor-pointer transition shrink-0 ${
                winnerFilter === key
                  ? key === "amazon"
                    ? "bg-amber-600 text-white"
                    : key === "monoprix"
                    ? "bg-rose-600 text-white"
                    : key === "carrefour"
                    ? "bg-blue-600 text-white"
                    : "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Automatic suggestions */}
      {suggestions.length > 0 && (
        <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-amber-950">
              <Sparkles className="h-4 w-4 text-amber-600" />
              <span>
                Associations automatiques détectées ({suggestions.length})
              </span>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs text-amber-800">
                Validez ou ignorez en 1 clic
              </span>
              {suggestions.length > 6 && (
                <button
                  type="button"
                  onClick={() => setShowAllSuggestions((v) => !v)}
                  className="text-xs font-semibold text-amber-900 underline hover:text-amber-700 cursor-pointer"
                >
                  {showAllSuggestions
                    ? "Afficher moins"
                    : `Tout voir (${suggestions.length})`}
                </button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {(showAllSuggestions ? suggestions : suggestions.slice(0, 6)).map(
              (s) => {
                const pairKey = `${s.retailerA}:${s.productA.rawLabel}::${s.retailerB}:${s.productB.rawLabel}`;
                const isBusy = busyKey === pairKey;
                const metaA = RETAILER_META[s.retailerA];
                const metaB = RETAILER_META[s.retailerB];

                return (
                  <div
                    key={pairKey}
                    className="bg-white rounded-xl border border-amber-200/80 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3"
                  >
                    <div className="min-w-0 space-y-1.5 text-xs flex-1">
                      <div className="flex items-start gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded font-semibold shrink-0 ${metaA.badgeClass}`}
                        >
                          {metaA.short} :{" "}
                          {formatSuggestionPrice(
                            s.productA,
                            s.recommendedMode
                          )}
                        </span>
                        <span className="font-medium text-slate-800 line-clamp-2">
                          {s.productA.rawLabel}
                        </span>
                      </div>
                      <div className="flex items-start gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded font-semibold shrink-0 ${metaB.badgeClass}`}
                        >
                          {metaB.short} :{" "}
                          {formatSuggestionPrice(
                            s.productB,
                            s.recommendedMode
                          )}
                        </span>
                        <span className="font-medium text-slate-800 line-clamp-2">
                          {s.productB.rawLabel}
                        </span>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleAcceptSuggestion(s)}
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-2 sm:py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>
                          {s.targetComparisonId !== null
                            ? "Compléter"
                            : "Valider"}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDismissSuggestion(s)}
                        title="Ne pas associer ces deux produits"
                        className="inline-flex items-center justify-center gap-1 px-2.5 py-2 sm:py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>Ignorer</span>
                      </button>
                    </div>
                  </div>
                );
              }
            )}
          </div>
        </div>
      )}

      {/* Duels list */}
      {filteredComparisons.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
          <p className="text-sm text-slate-600">
            {monoprixProducts.length === 0 && amazonProducts.length === 0
              ? "Importez au moins une facture Monoprix ou un export RGPD Amazon via « Importer des achats » pour comparer vos produits côte à côte."
              : "Aucun duel ne correspond à vos filtres. Validez une suggestion ci-dessus ou cliquez sur « Créer un duel »."}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredComparisons.map((c) => {
            const res = compareBasis === "net" ? c.net : c.shelf;
            const retailerEntries: Array<{
              retailer: Retailer;
              product: AggregatedProduct | null;
              price: number | null;
              subtitle: string;
            }> = [
              {
                retailer: "carrefour",
                product: c.carrefourProduct,
                price: res.carrefourPrice,
                subtitle: "Carrefour",
              },
              {
                retailer: "monoprix",
                product: c.monoprixProduct,
                price: res.monoprixPrice,
                subtitle: "Monoprix (-10% M+)",
              },
              {
                retailer: "amazon",
                product: c.amazonProduct,
                price: res.amazonPrice,
                subtitle: "Amazon",
              },
            ];

            return (
              <div
                key={c.id}
                className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-slate-900">
                      {c.name}
                    </h3>
                    <button
                      type="button"
                      disabled={busyKey === `mode-${c.id}`}
                      onClick={() => handleToggleMode(c)}
                      title="Basculer entre comparaison à l'unité et au kg / litre"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                    >
                      <Scale className="h-3 w-3" />
                      {c.compareMode === "per_kg_or_l"
                        ? "Comparé au kg / L"
                        : "Comparé à l'unité"}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    {(res.winner === "carrefour" ||
                      res.winner === "monoprix" ||
                      res.winner === "amazon") && (
                      <span
                        className={`px-3 py-1 rounded-full text-xs font-bold ${
                          RETAILER_META[res.winner].pillWinnerClass
                        }`}
                      >
                        Acheter {RETAILER_META[res.winner].name} (-
                        {res.savingsAmount?.toFixed(2)} {res.unitLabel} / -
                        {res.savingsPct}%)
                      </span>
                    )}
                    {res.winner === "tie" && (
                      <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-200 text-slate-800">
                        Prix identique
                      </span>
                    )}
                    {res.winner === "incomplete" && (
                      <span className="px-3 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                        Donnée manquante (&lt; 2 enseignes)
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() => openEditDuelModal(c)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 cursor-pointer"
                      title="Modifier le duel"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `del-${c.id}`}
                      onClick={() => handleDeleteDuel(c.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      title="Supprimer le duel"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* 3-retailer comparison cards */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-3">
                  {retailerEntries.map((entry) => {
                    const meta = RETAILER_META[entry.retailer];
                    const isWinner = res.winner === entry.retailer;
                    const p = entry.product;
                    return (
                      <div
                        key={entry.retailer}
                        className={`rounded-xl p-2.5 sm:p-3 border ${
                          isWinner
                            ? meta.cardWinnerClass
                            : "bg-slate-50/70 border-slate-200"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span
                            className={`text-[10px] sm:text-[11px] font-bold uppercase ${meta.titleClass}`}
                          >
                            {entry.subtitle}
                          </span>
                          {p && (
                            <span className="text-[10px] sm:text-[11px] text-slate-500 truncate">
                              {new Date(p.lastPurchaseDate).toLocaleDateString(
                                "fr-FR"
                              )}
                            </span>
                          )}
                        </div>
                        {p ? (
                          <div className="flex items-baseline justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-[11px] sm:text-xs font-medium text-slate-700 line-clamp-2">
                                {p.rawLabel}
                              </div>
                              {entry.retailer === "amazon" && p.externalCode && (
                                <a
                                  href={`https://www.amazon.fr/dp/${encodeURIComponent(
                                    p.externalCode
                                  )}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-0.5 text-[10px] font-mono text-amber-800 hover:underline mt-0.5"
                                >
                                  {p.externalCode}
                                  <ExternalLink className="h-2.5 w-2.5" />
                                </a>
                              )}
                            </div>
                            <div className="text-right shrink-0">
                              <span className="text-base sm:text-lg font-bold text-slate-900">
                                {entry.price?.toFixed(2)} {res.unitLabel}
                              </span>
                              {c.compareMode === "unit" &&
                                p.lastNetPricePerKgOrL !== null && (
                                  <div
                                    className={`text-[10px] sm:text-[11px] ${meta.subtextClass}`}
                                  >
                                    {(compareBasis === "net"
                                      ? p.lastNetPricePerKgOrL
                                      : p.lastPricePerKgOrL
                                    )?.toFixed(2)}{" "}
                                    €/{p.unitType === "L" ? "L" : "kg"}
                                  </div>
                                )}
                            </div>
                          </div>
                        ) : (
                          <div className="text-[11px] sm:text-xs text-slate-400 italic">
                            Non associé
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Duel Modal (3 retailers) */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-xs p-0 sm:p-4">
          <div className="w-full max-w-5xl bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92dvh]">
            <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 border-b border-slate-200 bg-slate-50">
              <h3 className="text-base font-bold text-slate-900">
                {editingId !== null
                  ? "Modifier la comparaison multi-enseignes"
                  : "Créer une comparaison multi-enseignes"}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nom du produit comparé
                  </label>
                  <input
                    type="text"
                    value={duelName}
                    onChange={(e) => setDuelName(e.target.value)}
                    placeholder="Ex: Sucrine, Lait sans lactose, Café en grains..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-base sm:text-sm outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Base de comparaison
                  </label>
                  <select
                    value={duelMode}
                    onChange={(e) =>
                      setDuelMode(e.target.value as CompareMode)
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-base sm:text-sm bg-white outline-none focus:border-blue-500"
                  >
                    <option value="unit">À l&apos;unité / paquet</option>
                    <option value="per_kg_or_l">Au kilo / au litre</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* Carrefour Picker */}
                <div className="border border-blue-200 rounded-xl p-3 bg-blue-50/30 space-y-2">
                  <div className="text-xs font-bold text-blue-900 uppercase">
                    Carrefour ({selectedCarrefour.length})
                  </div>
                  <input
                    type="text"
                    value={carrefourSearch}
                    onChange={(e) => setCarrefourSearch(e.target.value)}
                    placeholder="Rechercher Carrefour..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-blue-200 bg-white text-base sm:text-xs outline-none"
                  />
                  <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
                    {filteredCarrefourPicker.map((p) => {
                      const checked = selectedCarrefour.includes(p.rawLabel);
                      return (
                        <label
                          key={p.key}
                          className={`flex items-center justify-between gap-2 p-2 rounded-lg text-xs cursor-pointer border ${
                            checked
                              ? "bg-blue-100 border-blue-300 text-blue-950"
                              : "bg-white border-slate-200 hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setSelectedCarrefour((prev) =>
                                  checked
                                    ? prev.filter((x) => x !== p.rawLabel)
                                    : [...prev, p.rawLabel]
                                );
                                if (!duelName.trim()) setDuelName(p.rawLabel);
                              }}
                            />
                            <span className="truncate font-medium">
                              {p.rawLabel}
                            </span>
                          </div>
                          <span className="font-bold shrink-0">
                            {p.lastNetUnitPrice.toFixed(2)} €
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Monoprix Picker */}
                <div className="border border-rose-200 rounded-xl p-3 bg-rose-50/30 space-y-2">
                  <div className="text-xs font-bold text-rose-900 uppercase">
                    Monoprix ({selectedMonoprix.length})
                  </div>
                  <input
                    type="text"
                    value={monoprixSearch}
                    onChange={(e) => setMonoprixSearch(e.target.value)}
                    placeholder="Rechercher Monoprix..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white text-base sm:text-xs outline-none"
                  />
                  <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
                    {filteredMonoprixPicker.map((p) => {
                      const checked = selectedMonoprix.includes(p.rawLabel);
                      return (
                        <label
                          key={p.key}
                          className={`flex items-center justify-between gap-2 p-2 rounded-lg text-xs cursor-pointer border ${
                            checked
                              ? "bg-rose-100 border-rose-300 text-rose-950"
                              : "bg-white border-slate-200 hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setSelectedMonoprix((prev) =>
                                  checked
                                    ? prev.filter((x) => x !== p.rawLabel)
                                    : [...prev, p.rawLabel]
                                );
                                if (!duelName.trim()) setDuelName(p.rawLabel);
                              }}
                            />
                            <span className="truncate font-medium">
                              {p.rawLabel}
                            </span>
                          </div>
                          <span className="font-bold shrink-0">
                            {p.lastNetUnitPrice.toFixed(2)} €
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Amazon Picker */}
                <div className="border border-amber-200 rounded-xl p-3 bg-amber-50/30 space-y-2">
                  <div className="text-xs font-bold text-amber-900 uppercase">
                    Amazon ({selectedAmazon.length})
                  </div>
                  <input
                    type="text"
                    value={amazonSearch}
                    onChange={(e) => setAmazonSearch(e.target.value)}
                    placeholder="Rechercher Amazon ou ASIN..."
                    className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 bg-white text-base sm:text-xs outline-none"
                  />
                  <div className="max-h-56 overflow-y-auto space-y-1 pr-1">
                    {filteredAmazonPicker.map((p) => {
                      const checked = p.allRawLabels.some((lbl) =>
                        selectedAmazon.includes(lbl)
                      );
                      return (
                        <label
                          key={p.key}
                          className={`flex items-center justify-between gap-2 p-2 rounded-lg text-xs cursor-pointer border ${
                            checked
                              ? "bg-amber-100 border-amber-300 text-amber-950"
                              : "bg-white border-slate-200 hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setSelectedAmazon((prev) =>
                                  checked
                                    ? prev.filter(
                                        (x) => !p.allRawLabels.includes(x)
                                      )
                                    : [...prev, p.rawLabel]
                                );
                                if (!duelName.trim()) setDuelName(p.rawLabel);
                              }}
                            />
                            <span className="truncate font-medium">
                              {p.rawLabel}
                            </span>
                          </div>
                          <span className="font-bold shrink-0">
                            {p.lastNetUnitPrice.toFixed(2)} €
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 px-4 sm:px-6 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] border-t border-slate-200 bg-slate-50">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={
                  saving ||
                  !duelName.trim() ||
                  (selectedCarrefour.length === 0 &&
                    selectedMonoprix.length === 0 &&
                    selectedAmazon.length === 0)
                }
                onClick={handleSaveDuel}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {saving ? "Enregistrement..." : "Enregistrer ce duel"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
