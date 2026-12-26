"use client";

import { useState, useMemo, type DragEvent } from "react";
import {
  X,
  Upload,
  CheckCircle2,
  AlertTriangle,
  FileText,
  FolderSync,
  Package,
  HelpCircle,
  Search,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type { UpsertResult } from "@/lib/db/receipt-service";
import { extractAmazonCsvEntriesFromZip } from "@/lib/parser/amazon-zip";
import type { AmazonPreviewOrder } from "@/app/api/receipts/import-amazon/route";

interface SyncModalProps {
  open: boolean;
  onClose: () => void;
  onSyncSuccess: () => void;
  lastSyncAt: string | null;
}

type ImportTab = "pdf" | "amazon";

interface AmazonPreviewResponse {
  ok: boolean;
  summary: {
    filesProcessed: number;
    orderHistoryRows: number;
    returnedRows: number;
    validOrdersCount: number;
    cancelledExcludedCount: number;
    nonEurExcludedCount: number;
    returnedItemsExcludedCount: number;
    totalMatchingOrders: number;
    newOrdersCount: number;
    alreadyImportedCount: number;
  };
  orders: AmazonPreviewOrder[];
  warnings?: string[];
}

export function SyncModal({
  open,
  onClose,
  onSyncSuccess,
  lastSyncAt,
}: SyncModalProps) {
  const [activeTab, setActiveTab] = useState<ImportTab>("pdf");

  // PDF state
  const [loading, setLoading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "warning" | "error";
    title: string;
    results?: UpsertResult[];
    errors?: string[];
  } | null>(null);

  // Amazon GDPR state
  const [amazonHelpOpen, setAmazonHelpOpen] = useState(false);
  const [amazonDragActive, setAmazonDragActive] = useState(false);
  const [amazonLoading, setAmazonLoading] = useState(false);
  const [amazonCsvFiles, setAmazonCsvFiles] = useState<File[]>([]);
  const [amazonPreview, setAmazonPreview] =
    useState<AmazonPreviewResponse | null>(null);
  const [amazonSelectedIds, setAmazonSelectedIds] = useState<Set<string>>(
    new Set()
  );
  const [amazonSinceDate, setAmazonSinceDate] = useState("");
  const [amazonSearch, setAmazonSearch] = useState("");
  const [amazonHideExisting, setAmazonHideExisting] = useState(false);
  const [amazonFeedback, setAmazonFeedback] = useState<{
    type: "success" | "warning" | "error";
    title: string;
    results?: UpsertResult[];
    errors?: string[];
  } | null>(null);

  const visibleAmazonOrders = useMemo(() => {
    if (!amazonPreview) return [];
    const q = amazonSearch.trim().toLowerCase();
    const minTs = amazonSinceDate
      ? new Date(`${amazonSinceDate}T00:00:00.000Z`).getTime()
      : null;

    return amazonPreview.orders.filter((order) => {
      if (amazonHideExisting && order.alreadyImported) return false;
      if (minTs !== null && new Date(order.purchaseDate).getTime() < minTs) {
        return false;
      }
      if (q) {
        const hay = `${order.ticketKey} ${order.storeName} ${order.itemsPreview
          .map((i) => `${i.rawLabel} ${i.externalCode ?? ""}`)
          .join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [amazonPreview, amazonSearch, amazonSinceDate, amazonHideExisting]);

  const selectedVisibleNewCount = useMemo(
    () =>
      visibleAmazonOrders.filter(
        (o) => !o.alreadyImported && amazonSelectedIds.has(o.externalId)
      ).length,
    [visibleAmazonOrders, amazonSelectedIds]
  );

  if (!open) return null;

  async function uploadPdfFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList).filter((f) =>
      f.name.toLowerCase().endsWith(".pdf")
    );
    if (files.length === 0) {
      setFeedback({
        type: "error",
        title: "Veuillez sélectionner au moins un fichier .pdf",
      });
      return;
    }

    setLoading(true);
    setFeedback(null);
    try {
      const formData = new FormData();
      for (const file of files) {
        formData.append("files", file);
      }

      const res = await fetch("/api/receipts/upload", {
        method: "POST",
        body: formData,
      });
      const data = (await res.json()) as {
        insertedCount?: number;
        skippedCount?: number;
        results?: UpsertResult[];
        errors?: string[];
        error?: string;
      };

      if (!res.ok) {
        setFeedback({
          type: "error",
          title: data.error ?? "Erreur lors de l'import PDF",
          errors: data.errors,
        });
        return;
      }

      const inserted = data.insertedCount ?? 0;
      const skipped = data.skippedCount ?? 0;
      setFeedback({
        type: inserted > 0 ? "success" : "warning",
        title: `${inserted} nouveau(x) ticket(s) / facture(s) inséré(s), ${skipped} déjà présent(s) ignoré(s).`,
        results: data.results,
        errors: data.errors,
      });
      if (inserted > 0) {
        onSyncSuccess();
      }
    } catch (err) {
      setFeedback({
        type: "error",
        title: "Échec de l'envoi des fichiers PDF",
        errors: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleSyncLocalFolder() {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/receipts/sync-local", { method: "POST" });
      const data = (await res.json()) as {
        foundFiles?: string[];
        insertedCount?: number;
        skippedCount?: number;
        results?: UpsertResult[];
        errors?: string[];
      };

      const found = data.foundFiles?.length ?? 0;
      const inserted = data.insertedCount ?? 0;
      const skipped = data.skippedCount ?? 0;

      setFeedback({
        type: inserted > 0 ? "success" : "warning",
        title:
          found === 0
            ? "Aucun fichier PDF trouvé dans le dossier du serveur."
            : `${found} PDF scanné(s) : ${inserted} nouveau(x) inséré(s), ${skipped} déjà en base.`,
        results: data.results,
        errors: data.errors,
      });
      if (inserted > 0) {
        onSyncSuccess();
      }
    } catch (err) {
      setFeedback({
        type: "error",
        title: "Erreur lors du scan local",
        errors: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setLoading(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files?.length) {
      void uploadPdfFiles(e.dataTransfer.files);
    }
  }

  async function analyzeAmazonFiles(fileList: FileList | File[]) {
    const rawFiles = Array.from(fileList);
    const validInput = rawFiles.filter((f) => {
      const lower = f.name.toLowerCase();
      return lower.endsWith(".zip") || lower.endsWith(".csv");
    });

    if (validInput.length === 0) {
      setAmazonFeedback({
        type: "error",
        title:
          "Veuillez sélectionner une archive .zip Amazon RGPD ou des fichiers .csv (Order History.csv / Retail.OrderHistory*.csv).",
      });
      return;
    }

    setAmazonLoading(true);
    setAmazonFeedback(null);
    setAmazonPreview(null);

    try {
      // Extract only relevant CSVs from .zip archives client-side to stay well below Vercel's 4.5 MB limit
      const preparedCsvFiles: File[] = [];
      for (const file of validInput) {
        if (file.name.toLowerCase().endsWith(".zip")) {
          const buf = new Uint8Array(await file.arrayBuffer());
          const extracted = extractAmazonCsvEntriesFromZip(buf);
          if (extracted.length === 0) {
            throw new Error(
              `Aucun fichier Order History.csv ou Retail.OrderHistory*.csv trouvé dans ${file.name}. Vérifiez qu'il s'agit bien de l'export « Vos commandes » d'Amazon.`
            );
          }
          for (const entry of extracted) {
            const copy = new Uint8Array(entry.bytes);
            preparedCsvFiles.push(
              new File([copy], entry.name, { type: "text/csv" })
            );
          }
        } else {
          preparedCsvFiles.push(file);
        }
      }

      const formData = new FormData();
      formData.append("mode", "preview");
      for (const csv of preparedCsvFiles) {
        formData.append("files", csv);
      }

      const res = await fetch("/api/receipts/import-amazon", {
        method: "POST",
        body: formData,
      });
      const data = (await res.json()) as AmazonPreviewResponse & {
        error?: string;
      };

      if (!res.ok) {
        setAmazonFeedback({
          type: "error",
          title: data.error ?? "Impossible d'analyser l'export Amazon",
        });
        return;
      }

      setAmazonCsvFiles(preparedCsvFiles);
      setAmazonPreview(data);
      setAmazonSelectedIds(
        new Set(
          data.orders
            .filter((o) => !o.alreadyImported)
            .map((o) => o.externalId)
        )
      );
    } catch (err) {
      setAmazonFeedback({
        type: "error",
        title:
          err instanceof Error
            ? err.message
            : "Erreur lors de la lecture des fichiers Amazon",
      });
    } finally {
      setAmazonLoading(false);
    }
  }

  async function handleConfirmAmazonImport() {
    if (!amazonPreview || amazonCsvFiles.length === 0) return;
    const idsToImport = visibleAmazonOrders
      .filter((o) => !o.alreadyImported && amazonSelectedIds.has(o.externalId))
      .map((o) => o.externalId);

    if (idsToImport.length === 0) return;

    setAmazonLoading(true);
    setAmazonFeedback(null);
    try {
      const formData = new FormData();
      formData.append("mode", "import");
      if (amazonSinceDate) {
        formData.append("sinceDate", amazonSinceDate);
      }
      formData.append("selectedExternalIds", JSON.stringify(idsToImport));
      for (const csv of amazonCsvFiles) {
        formData.append("files", csv);
      }

      const res = await fetch("/api/receipts/import-amazon", {
        method: "POST",
        body: formData,
      });
      const data = (await res.json()) as {
        insertedCount?: number;
        skippedCount?: number;
        results?: UpsertResult[];
        errors?: string[];
        error?: string;
      };

      if (!res.ok) {
        setAmazonFeedback({
          type: "error",
          title: data.error ?? "Erreur lors de l'import Amazon",
          errors: data.errors,
        });
        return;
      }

      const inserted = data.insertedCount ?? 0;
      const skipped = data.skippedCount ?? 0;
      setAmazonFeedback({
        type: inserted > 0 ? "success" : "warning",
        title: `${inserted} nouvelle(s) commande(s) Amazon importée(s), ${skipped} doublon(s) ignoré(s).`,
        results: data.results,
        errors: data.errors,
      });
      setAmazonPreview(null);
      setAmazonCsvFiles([]);
      setAmazonSelectedIds(new Set());
      if (inserted > 0) {
        onSyncSuccess();
      }
    } catch (err) {
      setAmazonFeedback({
        type: "error",
        title: "Échec de l'import Amazon",
        errors: [err instanceof Error ? err.message : String(err)],
      });
    } finally {
      setAmazonLoading(false);
    }
  }

  function resetAmazonState() {
    setAmazonPreview(null);
    setAmazonCsvFiles([]);
    setAmazonSelectedIds(new Set());
    setAmazonFeedback(null);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full max-w-2xl bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 border-b border-slate-200 bg-slate-50">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
              <FileText className="h-5 w-5 text-blue-600 shrink-0" />
              <span>Importer des achats</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Carrefour, Monoprix & Amazon (PDF) ou Amazon (Export RGPD .zip /
              .csv).
              {lastSyncAt
                ? ` Dernier import : ${new Date(lastSyncAt).toLocaleDateString("fr-FR")}`
                : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-200/70 transition cursor-pointer"
            aria-label="Fermer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50/60 text-xs sm:text-sm font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab("pdf")}
            className={`py-2.5 px-3 flex items-center justify-center gap-1.5 border-b-2 transition cursor-pointer ${
              activeTab === "pdf"
                ? "border-blue-600 text-blue-700 bg-white"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <FileText className="h-4 w-4" />
            <span>PDF (Carrefour · Monoprix · Amazon)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("amazon")}
            className={`py-2.5 px-3 flex items-center justify-center gap-1.5 border-b-2 transition cursor-pointer ${
              activeTab === "amazon"
                ? "border-amber-600 text-amber-800 bg-white"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <Package className="h-4 w-4" />
            <span>Amazon (Export RGPD en masse)</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-6 overflow-y-auto space-y-4">
          {activeTab === "pdf" ? (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3 text-xs">
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3">
                  <div className="font-bold text-blue-900">
                    Carrefour (Magasin & Drive)
                  </div>
                  <p className="text-blue-800 mt-0.5">
                    Tickets <code>*_ticket.pdf</code> et factures Drive{" "}
                    <code>*_facture.pdf</code> : prix affiché, remises
                    immédiates, cagnotte Club et poids vrac.
                  </p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                  <div className="font-bold text-rose-900">
                    Monoprix.fr (Courses)
                  </div>
                  <p className="text-rose-800 mt-0.5">
                    Factures PDF Monoprix : promos articles,{" "}
                    <strong>10% remise M+</strong> répartie sur chaque article
                    et frais séparés.
                  </p>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                  <div className="font-bold text-amber-950">
                    Amazon.fr (Factures PDF)
                  </div>
                  <p className="text-amber-900 mt-0.5">
                    Factures PDF Amazon : articles, ASIN, TVA, remises et frais
                    de livraison séparés (sans données personnelles).
                  </p>
                </div>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleDrop}
                className={`border-2 border-dashed rounded-2xl p-5 sm:p-8 text-center transition ${
                  dragActive
                    ? "border-blue-500 bg-blue-50"
                    : "border-slate-300 hover:border-slate-400 bg-slate-50/50"
                }`}
              >
                <Upload className="h-7 w-7 sm:h-8 sm:w-8 text-blue-600 mx-auto mb-2.5 sm:mb-3" />
                <p className="text-sm font-semibold text-slate-800">
                  Sélectionnez ou déposez vos tickets et factures (.pdf)
                </p>
                <p className="text-xs text-slate-500 mt-1 mb-4">
                  Vous pouvez importer plusieurs PDF des trois enseignes
                  (Carrefour, Monoprix, Amazon) à la fois. Les doublons sont
                  ignorés.
                </p>
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  <span>
                    {loading
                      ? "Import en cours..."
                      : "Choisir des fichiers PDF"}
                  </span>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    multiple
                    disabled={loading}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void uploadPdfFiles(e.target.files);
                      }
                    }}
                  />
                </label>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-xs text-slate-600">
                  <p className="font-semibold text-slate-800">
                    Synchroniser les PDF du dossier serveur
                  </p>
                  <p>
                    Scanne les fichiers <code>*.pdf</code> placés à la racine du
                    projet local.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleSyncLocalFolder}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <FolderSync className="h-4 w-4 text-blue-600" />
                  <span>Scanner</span>
                </button>
              </div>

              {feedback && (
                <div
                  className={`rounded-xl p-4 border text-sm space-y-2 ${
                    feedback.type === "success"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                      : feedback.type === "warning"
                      ? "bg-amber-50 border-amber-200 text-amber-900"
                      : "bg-red-50 border-red-200 text-red-900"
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    {feedback.type === "success" ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-2 flex-1">
                      <p className="font-semibold">{feedback.title}</p>

                      {feedback.results && feedback.results.length > 0 && (
                        <ul className="space-y-1 text-xs">
                          {feedback.results.map((r) => (
                            <li
                              key={r.externalId}
                              className="flex flex-wrap items-center justify-between gap-2 bg-white/70 rounded-lg px-2.5 py-1.5"
                            >
                              <span className="font-medium">
                                <span
                                  className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase mr-1.5 ${
                                    r.retailer === "monoprix"
                                      ? "bg-rose-100 text-rose-800"
                                      : r.retailer === "amazon"
                                      ? "bg-amber-100 text-amber-900"
                                      : "bg-blue-100 text-blue-800"
                                  }`}
                                >
                                  {r.retailer}
                                </span>
                                {r.storeName} (#{r.ticketKey}) · {r.itemCount}{" "}
                                art.
                              </span>
                              <span className="font-semibold">
                                {r.totalPaid.toFixed(2)} € ·{" "}
                                {r.inserted ? (
                                  <span className="text-emerald-700">
                                    Ajouté
                                  </span>
                                ) : (
                                  <span className="text-slate-500">
                                    Déjà en base
                                  </span>
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {feedback.errors && feedback.errors.length > 0 && (
                        <ul className="list-disc list-inside text-xs space-y-0.5 text-rose-800">
                          {feedback.errors.map((d, i) => (
                            <li key={i}>{d}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Amazon GDPR Help Box */}
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs">
                <button
                  type="button"
                  onClick={() => setAmazonHelpOpen((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left font-bold text-amber-950 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <HelpCircle className="h-4 w-4 text-amber-700 shrink-0" />
                    <span>Comment obtenir mon export RGPD Amazon.fr ?</span>
                  </span>
                  {amazonHelpOpen ? (
                    <ChevronUp className="h-4 w-4 text-amber-700 shrink-0" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-amber-700 shrink-0" />
                  )}
                </button>
                {amazonHelpOpen && (
                  <ol className="mt-2.5 space-y-1 list-decimal list-inside text-amber-900 leading-relaxed">
                    <li>
                      Sur <strong>amazon.fr</strong>, ouvrez{" "}
                      <strong>Votre compte</strong> →{" "}
                      <strong>Demander mes données</strong> (Confidentialité).
                    </li>
                    <li>
                      Sélectionnez uniquement <strong>Vos commandes</strong> et
                      validez la demande.
                    </li>
                    <li>
                      Confirmez le lien reçu par e-mail, puis téléchargez
                      l&apos;archive <code>.zip</code> dès qu&apos;Amazon vous
                      l&apos;envoie.
                    </li>
                    <li>
                      Déposez directement ce <code>.zip</code> (ou{" "}
                      <code>Order History.csv</code> /{" "}
                      <code>Retail.OrderHistory.*.csv</code>) ci-dessous : les
                      commandes annulées, retours et doublons déjà importés sont
                      exclus automatiquement.
                    </li>
                  </ol>
                )}
              </div>

              {!amazonPreview ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setAmazonDragActive(true);
                  }}
                  onDragLeave={() => setAmazonDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setAmazonDragActive(false);
                    if (e.dataTransfer.files?.length) {
                      void analyzeAmazonFiles(e.dataTransfer.files);
                    }
                  }}
                  className={`border-2 border-dashed rounded-2xl p-5 sm:p-7 text-center transition ${
                    amazonDragActive
                      ? "border-amber-500 bg-amber-50"
                      : "border-slate-300 hover:border-amber-400 bg-slate-50/50"
                  }`}
                >
                  <Package className="h-8 w-8 text-amber-600 mx-auto mb-2.5" />
                  <p className="text-sm font-semibold text-slate-800">
                    Déposez votre archive <code>.zip</code> « Vos commandes » ou
                    vos <code>.csv</code> Amazon
                  </p>
                  <p className="text-xs text-slate-500 mt-1 mb-4">
                    Le ZIP est décompressé localement dans votre navigateur :
                    seuls les fichiers <code>Order History.csv</code> /{" "}
                    <code>Retail.OrderHistory*.csv</code> et retours sont lus
                    (les photos/PDF de livraison sont ignorés).
                  </p>
                  <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer">
                    <Upload className="h-3.5 w-3.5" />
                    <span>
                      {amazonLoading
                        ? "Analyse en cours..."
                        : "Choisir un .zip ou .csv Amazon"}
                    </span>
                    <input
                      type="file"
                      accept=".zip,.csv,application/zip,text/csv"
                      multiple
                      disabled={amazonLoading}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void analyzeAmazonFiles(e.target.files);
                        }
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              ) : (
                <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-bold text-slate-900 text-sm">
                      Aperçu avant import ({amazonPreview.orders.length}{" "}
                      commande(s))
                    </div>
                    <button
                      type="button"
                      onClick={resetAmazonState}
                      className="text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg hover:bg-slate-200/70 cursor-pointer"
                    >
                      Changer de fichier
                    </button>
                  </div>

                  {/* Counters */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="bg-white rounded-xl border border-emerald-200 p-2">
                      <div className="text-slate-500">Nouvelles</div>
                      <div className="text-base font-bold text-emerald-700">
                        {amazonPreview.summary.newOrdersCount}
                      </div>
                    </div>
                    <div className="bg-white rounded-xl border border-slate-200 p-2">
                      <div className="text-slate-500">Déjà en base</div>
                      <div className="text-base font-bold text-slate-600">
                        {amazonPreview.summary.alreadyImportedCount}
                      </div>
                    </div>
                    <div className="bg-white rounded-xl border border-slate-200 p-2">
                      <div className="text-slate-500">Annulées / ≠EUR</div>
                      <div className="text-base font-bold text-slate-600">
                        {amazonPreview.summary.cancelledExcludedCount +
                          amazonPreview.summary.nonEurExcludedCount}
                      </div>
                    </div>
                    <div className="bg-white rounded-xl border border-slate-200 p-2">
                      <div className="text-slate-500">Retours exclus</div>
                      <div className="text-base font-bold text-slate-600">
                        {amazonPreview.summary.returnedItemsExcludedCount}
                      </div>
                    </div>
                  </div>

                  {/* Filters */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="relative">
                      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
                      <input
                        type="text"
                        value={amazonSearch}
                        onChange={(e) => setAmazonSearch(e.target.value)}
                        placeholder="Filtrer par produit ou n° commande..."
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs outline-none focus:border-amber-500"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-slate-600 shrink-0">Depuis :</span>
                      <input
                        type="date"
                        value={amazonSinceDate}
                        onChange={(e) => setAmazonSinceDate(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={amazonHideExisting}
                        onChange={(e) =>
                          setAmazonHideExisting(e.target.checked)
                        }
                      />
                      <span>Masquer les commandes déjà importées</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setAmazonSelectedIds((prev) => {
                            const next = new Set(prev);
                            for (const o of visibleAmazonOrders) {
                              if (!o.alreadyImported) next.add(o.externalId);
                            }
                            return next;
                          })
                        }
                        className="font-semibold text-amber-800 hover:underline cursor-pointer"
                      >
                        Tout cocher
                      </button>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() =>
                          setAmazonSelectedIds((prev) => {
                            const next = new Set(prev);
                            for (const o of visibleAmazonOrders) {
                              next.delete(o.externalId);
                            }
                            return next;
                          })
                        }
                        className="font-semibold text-slate-600 hover:underline cursor-pointer"
                      >
                        Tout décocher
                      </button>
                    </div>
                  </div>

                  {/* Order list */}
                  <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                    {visibleAmazonOrders.length === 0 ? (
                      <div className="bg-white rounded-xl border border-slate-200 p-4 text-center text-slate-500">
                        Aucune commande ne correspond aux filtres.
                      </div>
                    ) : (
                      visibleAmazonOrders.map((order) => {
                        const checked =
                          !order.alreadyImported &&
                          amazonSelectedIds.has(order.externalId);
                        return (
                          <label
                            key={order.externalId}
                            className={`flex items-start justify-between gap-2.5 p-2.5 rounded-xl border transition ${
                              order.alreadyImported
                                ? "bg-slate-100/70 border-slate-200 opacity-70 cursor-not-allowed"
                                : checked
                                ? "bg-amber-50/80 border-amber-300 cursor-pointer"
                                : "bg-white border-slate-200 hover:bg-slate-50 cursor-pointer"
                            }`}
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <input
                                type="checkbox"
                                disabled={order.alreadyImported}
                                checked={checked}
                                onChange={() => {
                                  if (order.alreadyImported) return;
                                  setAmazonSelectedIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(order.externalId)) {
                                      next.delete(order.externalId);
                                    } else {
                                      next.add(order.externalId);
                                    }
                                    return next;
                                  });
                                }}
                                className="mt-0.5"
                              />
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-bold text-slate-900">
                                    {new Date(
                                      order.purchaseDate
                                    ).toLocaleDateString("fr-FR")}
                                  </span>
                                  <span className="font-mono text-[11px] text-slate-500">
                                    #{order.ticketKey}
                                  </span>
                                  {order.alreadyImported && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-bold">
                                      Déjà en base
                                    </span>
                                  )}
                                </div>
                                <div className="text-slate-700 line-clamp-2">
                                  {order.itemsPreview
                                    .map((i) =>
                                      i.quantity > 1
                                        ? `${i.quantity}× ${i.rawLabel}`
                                        : i.rawLabel
                                    )
                                    .join(" · ")}
                                </div>
                                {(order.totalImmediateDiscount > 0 ||
                                  order.extraFees > 0) && (
                                  <div className="text-[11px] text-slate-500">
                                    {order.totalImmediateDiscount > 0 && (
                                      <span className="text-emerald-700 mr-2">
                                        Remise -
                                        {order.totalImmediateDiscount.toFixed(
                                          2
                                        )}{" "}
                                        €
                                      </span>
                                    )}
                                    {order.extraFees > 0 && (
                                      <span>
                                        Livraison +{order.extraFees.toFixed(2)}{" "}
                                        €
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="font-bold text-slate-900 shrink-0">
                              {order.totalPaid.toFixed(2)} €
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={amazonLoading}
                      onClick={resetAmazonState}
                      className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 font-medium text-slate-700 cursor-pointer"
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      disabled={amazonLoading || selectedVisibleNewCount === 0}
                      onClick={handleConfirmAmazonImport}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                    >
                      {amazonLoading
                        ? "Import en cours..."
                        : `Importer ${selectedVisibleNewCount} commande(s)`}
                    </button>
                  </div>
                </div>
              )}

              {amazonFeedback && (
                <div
                  className={`rounded-xl p-4 border text-sm space-y-2 ${
                    amazonFeedback.type === "success"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                      : amazonFeedback.type === "warning"
                      ? "bg-amber-50 border-amber-200 text-amber-900"
                      : "bg-red-50 border-red-200 text-red-900"
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    {amazonFeedback.type === "success" ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-1 flex-1">
                      <p className="font-semibold">{amazonFeedback.title}</p>
                      {amazonFeedback.errors &&
                        amazonFeedback.errors.length > 0 && (
                          <ul className="list-disc list-inside text-xs space-y-0.5 text-rose-800">
                            {amazonFeedback.errors.map((d, i) => (
                              <li key={i}>{d}</li>
                            ))}
                          </ul>
                        )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
