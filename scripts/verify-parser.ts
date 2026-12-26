import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { NextRequest } from "next/server";

// Use an isolated temporary PGlite directory so tests never touch local .pgdata and run cleanly in CI
const tempPgDir =
  process.env.PGLITE_DATA_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "shop-comparison-test-"));
const createdTempPgDir = !process.env.PGLITE_DATA_DIR;
process.env.PGLITE_DATA_DIR = tempPgDir;

import {
  parseAmazonFromDocument,
  parseAmazonGdprFiles,
  parseReceiptPdf,
} from "../src/lib/parser";
import { parseCarrefourFromDocument } from "../src/lib/parser/carrefour-pdf";
import {
  isCarrefourDriveDocument,
  parseCarrefourDriveFromDocument,
} from "../src/lib/parser/carrefour-drive-pdf";
import { parseMonoprixFromDocument } from "../src/lib/parser/monoprix-pdf";
import { extractPackageMetrics } from "../src/lib/parser/normalize";
import type {
  ExtractedPdfDocument,
  PdfTextItem,
} from "../src/lib/parser/pdf-text";
import {
  insertParsedReceiptIfNew,
  listAggregatedProducts,
  listReceipts,
} from "../src/lib/db/receipt-service";
import {
  computeSuggestedMatches,
  listComparisonsWithPrices,
  undismissSuggestion,
} from "../src/lib/db/comparison-service";
import { closeDb, ensureDbInitialized } from "../src/lib/db";
import { GET as getReceiptsRoute } from "../src/app/api/receipts/route";
import { DELETE as deleteReceiptRoute } from "../src/app/api/receipts/[id]/route";
import { POST as postImportAmazonRoute } from "../src/app/api/receipts/import-amazon/route";
import { GET as getProductsRoute } from "../src/app/api/products/route";
import { POST as postProductNoteRoute } from "../src/app/api/products/note/route";
import {
  GET as getComparisonsRoute,
  POST as postComparisonRoute,
} from "../src/app/api/comparisons/route";
import { POST as postDismissSuggestionRoute } from "../src/app/api/comparisons/dismiss/route";
import {
  PATCH as patchComparisonRoute,
  DELETE as deleteComparisonRoute,
} from "../src/app/api/comparisons/[id]/route";
import { GET as getBackupExportRoute } from "../src/app/api/backup/export/route";
import { POST as postBackupImportRoute } from "../src/app/api/backup/import/route";

function buildCarrefourFixture(
  opts: {
    storeName: string;
    dateStr: string;
    footerStr: string;
    lines: string[];
    fileName: string;
  }
): ExtractedPdfDocument {
  const allLines = [
    opts.storeName,
    "Tél: 01 46 00 00 00",
    opts.dateStr,
    "TVA Produit QTE P.U. Montant",
    ...opts.lines,
    "Ma carte Club Carrefour : 9135720000200557654",
    opts.footerStr,
    "123456789012345678901234",
  ];
  return {
    pages: [{ pageNumber: 1, items: [], lines: allLines }],
    allLines,
  };
}

function makeMonoprixRow(
  y: number,
  labelLines: string[],
  ht: string,
  vat: string,
  ttc: string,
  remise: string,
  qty: number,
  total: string
): PdfTextItem[] {
  const items: PdfTextItem[] = [];
  labelLines.forEach((line, idx) => {
    items.push({
      str: line,
      x: 70,
      y:
        y +
        (labelLines.length - 1 - idx) * 10 -
        (labelLines.length > 1 ? 5 : 0),
      width: 120,
    });
  });
  items.push(
    { str: `${ht} €`, x: 230, y, width: 30 },
    { str: vat, x: 270, y: y + 2, width: 18 },
    { str: "%", x: 272, y: y - 7, width: 10 },
    { str: `${ttc} €`, x: 300, y, width: 30 },
    { str: `${remise} €`, x: 345, y, width: 30 },
    { str: String(qty), x: 390, y, width: 10 },
    { str: `${total} €`, x: 420, y, width: 35 }
  );
  return items;
}

function buildMonoprixInvoiceFixture(): ExtractedPdfDocument {
  const page1Items: PdfTextItem[] = [
    { str: "MONOPRIX.fr", x: 70, y: 780, width: 100 },
    { str: "Nom du client : Carol texier", x: 70, y: 720, width: 140 },
    { str: "N° de facture : 1156958913842", x: 70, y: 705, width: 140 },
    { str: "Votre e-mail : carol.texier@gmail.com", x: 70, y: 690, width: 160 },
    {
      str: "Date de la commande : samedi, 14/11/2026 11:47",
      x: 70,
      y: 675,
      width: 200,
    },
    {
      str: "87 Rue Gallieni, 92100 Boulogne-Billancourt, France",
      x: 310,
      y: 690,
      width: 180,
    },
    { str: "Libellé produit", x: 70, y: 600, width: 80 },
    ...makeMonoprixRow(
      570,
      ["Boule d'Or Mimolette Demi-Vieille Affiné 7", "Mois 250g"],
      "5,01",
      "5,5",
      "5,29",
      "5,29",
      1,
      "5,29"
    ),
    ...makeMonoprixRow(
      540,
      ["Cœur de Sucrine x3"],
      "1,70",
      "5,5",
      "1,79",
      "1,79",
      2,
      "3,58"
    ),
    ...makeMonoprixRow(
      510,
      ["Monoprix Liégeois au chocolat x4 pots, 400g"],
      "1,32",
      "5,5",
      "1,39",
      "1,39",
      1,
      "1,39"
    ),
    ...makeMonoprixRow(
      480,
      ["Volvic Eau Minérale Naturelle Volcanique", "6x1,5L"],
      "3,88",
      "5,5",
      "4,09",
      "3,27",
      2,
      "6,54"
    ),
    ...makeMonoprixRow(
      450,
      ["Lavazza Espresso Grains 1kg"],
      "16,97",
      "5,5",
      "17,90",
      "17,90",
      1,
      "17,90"
    ),
    { str: "Nombre total d'articles", x: 300, y: 400, width: 100 },
  ];

  const page1Lines = [
    "MONOPRIX.fr Courses",
    "Nom du client : Carol texier",
    "N° de facture : 1156958913842",
    "Votre e-mail : carol.texier@gmail.com",
    "Date de la commande : samedi, 14/11/2026 11:47",
    "Date de la livraison : dimanche, 15/11/2026",
    "87 Rue Gallieni, 92100 Boulogne-Billancourt, France",
    "Utilisation cagnotte : 0,00 €",
    "Cagnotté : 0,00 €",
    "Nombre total d'articles 7",
    "Nombre de produits 5",
    "Total des marchandises HT 34,47 €",
    "Total des marchandises 36,34 €",
    "TTC",
    "Total remises marchandises 1,64 €",
    "Frais de préparation 2,00 €",
    "Frais de livraison 0,00 €",
    "10% remise M+ 3,47 €",
    "Total de la commande 33,23 €",
  ];

  return {
    pages: [{ pageNumber: 1, items: page1Items, lines: page1Lines }],
    allLines: page1Lines,
  };
}

function buildAmazonZipFixture(): Uint8Array {
  const orderHistoryCsv = [
    "Website,Order ID,Order Date,Purchase Order Number,Currency,Unit Price,Unit Price Tax,Shipping Charge,Total Discounts,Total Owed,Shipment Item Subtotal,Shipment Item Subtotal Tax,ASIN,Product Condition,Quantity,Payment Instrument Type,Order Status,Shipment Status,Shipping Address,Billing Address,Product Name",
    '"Amazon.fr","405-1111111-1111111","2026-11-18T10:15:00Z","N/A","EUR","14.00","0.77","0.00","1.50","13.27","14.00","0.77","B08LAVAZZA","New","1","Visa - 4242","Closed","Shipped","12 Rue de la Paix, 75002 Paris","12 Rue de la Paix, 75002 Paris","Lavazza Qualita Oro Café en Grains 1kg"',
    '"Amazon.fr","405-1111111-1111111","2026-11-18T10:15:00Z","N/A","EUR","10.00","0.55","2.99","0.00","13.54","10.00","0.55","B09VOLVIC6","New","1","Visa - 4242","Closed","Shipped","12 Rue de la Paix, 75002 Paris","12 Rue de la Paix, 75002 Paris","Volvic Eau Minérale Naturelle Pack de 6 x 1,5L"',
    '"Amazon.fr","405-2222222-2222222","2026-11-25T16:30:00Z","N/A","EUR","13.50","0.74","0.00","0.00","14.24","13.50","0.74","B08LAVAZZA","New","1","Gift Certificate/Card","Closed","Shipped","12 Rue de la Paix, 75002 Paris","12 Rue de la Paix, 75002 Paris","Lavazza Qualita Oro Café en Grains Paquet 1kg (Nouveau format)"',
    '"Amazon.fr","405-2222222-2222222","2026-11-25T16:30:00Z","N/A","EUR","19.99","3.33","0.00","0.00","23.32","19.99","3.33","B07RETURNED","New","1","Gift Certificate/Card","Closed","Shipped","12 Rue de la Paix, 75002 Paris","12 Rue de la Paix, 75002 Paris","Casque Audio Retourné"',
    '"Amazon.fr","405-3333333-3333333","2026-11-20T09:00:00Z","N/A","EUR","29.90","0.00","0.00","0.00","0.00","","","B00CANCELED","New","1","Visa - 4242","Cancelled","Not Available","12 Rue de la Paix, 75002 Paris","12 Rue de la Paix, 75002 Paris","Article Annulé"',
    '"Amazon.com","112-4444444-4444444","2026-11-21T12:00:00Z","N/A","USD","12.00","0.00","0.00","0.00","12.00","","","B00USDPACK","New","1","Visa - 4242","Closed","Shipped","12 Rue de la Paix, 75002 Paris","12 Rue de la Paix, 75002 Paris","US Dollar Item"',
  ].join("\n");

  const ordersReturnedCsv = [
    "Order ID,ASIN,Quantity Returned,Return Reason",
    '"405-2222222-2222222","B07RETURNED","1","Unwanted item"',
  ].join("\n");

  return zipSync({
    "Retail.OrderHistory.1/Retail.OrderHistory.1.csv": strToU8(orderHistoryCsv),
    "Retail.OrdersReturned.1/Retail.OrdersReturned.1.csv":
      strToU8(ordersReturnedCsv),
    "Retail.CustomerReviews.1/unrelated.csv": strToU8("ignored"),
  });
}

function buildAmazon2026ZipFixture(): Uint8Array {
  const orderHistoryCsv = [
    "ASIN,Billing Address,Carrier Name & Tracking Number,Currency,Department,Gift Message,Gift Recipient Contact,Gift Sender Name,Item Serial Number,Order Date,Order ID,Order Status,Original Quantity,Payment Method Type,Product Condition,Product Name,Purchase Order Number,Ship Date,Shipment Item Subtotal,Shipment Item Subtotal Tax,Shipment Status,Shipping Address,Shipping Charge,Total Amount,Total Discounts,Unit Price,Unit Price Tax,Website",
    '"B08TEST2026","10 Rue Demo","TRACK1","EUR","Grocery","Not Applicable","Not Applicable","Not Applicable","Not Available","2026-11-28T14:12:33Z","406-1111111-2222222","Closed","2","Visa - 9876","New","Café Moulu Bio Lot de 2 x 250g","Not Applicable","2026-11-29T09:00:00Z","20.00","1.10","Shipped","10 Rue Demo","0","19.90","\'-0.5\'","9.90","0.55","Amazon.fr"',
    '"B08RETREQ1","10 Rue Demo","TRACK2","EUR","Electronics","Not Applicable","Not Applicable","Not Applicable","Not Available","2026-11-27T10:00:00Z","406-3333333-4444444","Closed","1","Gift Certificate/Card","New","Câble USB-C Retourné via Return Requests","Not Applicable","2026-11-28T09:00:00Z","12.00","2.40","Shipped","10 Rue Demo","0","14.40","0","12.00","2.40","Amazon.fr"',
    '"B08REFUND2","10 Rue Demo","TRACK3","EUR","Home","Not Applicable","Not Applicable","Not Applicable","Not Available","2026-11-26T10:00:00Z","406-5555555-6666666","Closed","1","Visa - 9876","New","Lampe Retournée via Refund Details","Not Applicable","2026-11-27T09:00:00Z","9.40","1.88","Shipped","10 Rue Demo","0","11.28","0","9.40","1.88","Amazon.fr"',
    '"B08CANC2026","10 Rue Demo","Not Available","EUR","Home","Not Applicable","Not Applicable","Not Applicable","Not Available","2026-11-25T10:00:00Z","406-7777777-8888888","Cancelled","1","Visa - 9876","New","Commande Annulée","Not Applicable","Not Available","","","Not Available","10 Rue Demo","0","0","0","15.00","0","Amazon.fr"',
  ].join("\n");

  const returnRequestsCsv = [
    "ASIN,Order ID,Product Name,Return Reason Code,Return Shipping Method",
    '"B08RETREQ1","406-3333333-4444444","Câble USB-C Retourné via Return Requests","CR-UNWANTED_ITEM","Not Applicable"',
  ].join("\n");

  const refundDetailsCsv = [
    "Creation Date,Currency,Direct Debit Refund Amount,Disbursement Type,Order ID,Payment Status,Quantity,Refund Amount,Refund Date,Reversal Amount State,Reversal Reason,Reversal Status,Website",
    '"2026-11-28T17:00:00Z","EUR","0","Refund","406-5555555-6666666","Paid","1","11.28","2026-11-28T19:00:00Z","Final","Customer return","Completed","Amazon.fr"',
  ].join("\n");

  return zipSync({
    "Your Amazon Orders/Order History.csv": strToU8(orderHistoryCsv),
    "Your Amazon Orders/Digital Content Orders.csv": strToU8("Order ID,Product Name\nD01-1,Prime"),
    "Your Returns & Refunds/Return Requests.csv": strToU8(returnRequestsCsv),
    "Your Returns & Refunds/Refund Details.csv": strToU8(refundDetailsCsv),
  });
}

function buildAmazonPdfFixture(): ExtractedPdfDocument {
  const items: PdfTextItem[] = [
    { str: "Facture", x: 516, y: 802, width: 40 },
    { str: "Payé", x: 342, y: 760, width: 24 },
    { str: "Référence de paiement 3kB6B4IbOEBU1JboDTpn", x: 342, y: 745, width: 150 },
    { str: "Vendu par ProTrade Demo GmbH", x: 342, y: 732, width: 140 },
    { str: "Date de la facture/Date de la livraison", x: 344, y: 690, width: 130 },
    { str: "07 décembre 2026", x: 480, y: 690, width: 70 },
    { str: "Numéro de la facture", x: 344, y: 677, width: 90 },
    { str: "DE6004SK15TEST", x: 480, y: 677, width: 70 },
    { str: "Total à payer", x: 344, y: 663, width: 60 },
    { str: "54,90 €", x: 480, y: 663, width: 35 },
    { str: "JEAN DUPONT", x: 63, y: 684, width: 80 },
    { str: "12 RUE DEMO", x: 63, y: 671, width: 80 },
    {
      str: "Veuillez contacter le Service Client en visitant le lien suivant: www.amazon.fr/contact-us",
      x: 34,
      y: 606,
      width: 300,
    },
    { str: "Date de la commande", x: 35, y: 439, width: 90 },
    { str: "05 décembre 2026", x: 154, y: 439, width: 70 },
    { str: "Numéro de la commande", x: 35, y: 426, width: 100 },
    { str: "406-0800588-8827529", x: 154, y: 426, width: 90 },
    { str: "Détails de la facture", x: 38, y: 382, width: 90 },
    { str: "Description", x: 38, y: 361, width: 60 },
    { str: "Qté", x: 309, y: 361, width: 20 },
    { str: "Prix Unitaire", x: 345, y: 361, width: 50 },
    { str: "Taux TVA", x: 411, y: 361, width: 40 },
    { str: "Prix Unitaire", x: 469, y: 361, width: 50 },
    { str: "Total", x: 538, y: 361, width: 25 },
    // Product 1 (with continuation line & ASIN)
    { str: "ARTECSIS® Casier à Bouteilles pour 36 Bouteilles, Étagère à Vin, Range", x: 38, y: 330, width: 250 },
    { str: "1", x: 317, y: 330, width: 8 },
    { str: "52,04 €", x: 363, y: 330, width: 32 },
    { str: "5,5 %", x: 426, y: 330, width: 24 },
    { str: "54,90 €", x: 487, y: 330, width: 32 },
    { str: "54,90 €", x: 532, y: 330, width: 32 },
    { str: "Bouteille en Plastique Gris Granite", x: 38, y: 316, width: 140 },
    { str: "ASIN: B071GL49J6", x: 38, y: 303, width: 80 },
    // Shipping row
    { str: "Frais d'expédition", x: 38, y: 282, width: 70 },
    { str: "0,00 €", x: 367, y: 282, width: 28 },
    { str: "0,00 €", x: 491, y: 282, width: 28 },
    { str: "0,00 €", x: 536, y: 282, width: 28 },
    { str: "Facture Total", x: 298, y: 259, width: 60 },
    { str: "54,90 €", x: 523, y: 259, width: 35 },
  ];

  const lines = [
    "Facture",
    "Vendu par ProTrade Demo GmbH",
    "Date de la facture/Date de la livraison 07 décembre 2026",
    "Numéro de la facture DE6004SK15TEST",
    "JEAN DUPONT",
    "12 RUE DEMO",
    "Total à payer 54,90 €",
    "Veuillez contacter le Service Client en visitant le lien suivant: www.amazon.fr/contact-us",
    "Date de la commande 05 décembre 2026",
    "Numéro de la commande 406-0800588-8827529",
    "Facture Total 54,90 €",
  ];

  return { pages: [{ pageNumber: 1, items, lines }], allLines: lines };
}

function buildAmazonMultiItemPdfFixture(): ExtractedPdfDocument {
  const items: PdfTextItem[] = [
    { str: "Description", x: 38, y: 400, width: 60 },
    { str: "Volvic Pack de 6 x 1,5L", x: 38, y: 370, width: 120 },
    { str: "2", x: 317, y: 370, width: 8 },
    { str: "3,88 €", x: 363, y: 370, width: 30 },
    { str: "5,5 %", x: 426, y: 370, width: 24 },
    { str: "4,09 €", x: 487, y: 370, width: 30 },
    { str: "8,18 €", x: 532, y: 370, width: 30 },
    { str: "ASIN: B09VOLVIC6", x: 38, y: 356, width: 80 },
    { str: "Remise Prévoyez et Économisez", x: 38, y: 338, width: 130 },
    { str: "-0,78 €", x: 363, y: 338, width: 30 },
    { str: "-0,82 €", x: 532, y: 338, width: 30 },
    { str: "Frais d'expédition", x: 38, y: 315, width: 70 },
    { str: "2,49 €", x: 367, y: 315, width: 28 },
    { str: "2,99 €", x: 491, y: 315, width: 28 },
    { str: "2,99 €", x: 536, y: 315, width: 28 },
    { str: "Facture Total", x: 298, y: 285, width: 60 },
    { str: "10,35 €", x: 523, y: 285, width: 35 },
  ];
  const lines = [
    "www.amazon.fr/contact-us",
    "Date de la commande 10 novembre 2026",
    "Numéro de la commande 405-9999999-8888888",
    "Numéro de la facture FR600TEST999",
    "Vendu par Amazon EU S.à r.l.",
    "Facture Total 10,35 €",
  ];
  return { pages: [{ pageNumber: 1, items, lines }], allLines: lines };
}

function makeCarrefourDriveHeader(pageNum: number, totalPages: number): {
  items: PdfTextItem[];
  lines: string[];
} {
  const items: PdfTextItem[] = [
    { str: "CARREFOUR DRIVE", x: 23, y: 764, width: 77 },
    { str: "1 AVENUE DU GENERAL SARRAIL", x: 23, y: 754, width: 130 },
    { str: "75016 PARIS", x: 23, y: 745, width: 48 },
    { str: "FRANCE", x: 23, y: 736, width: 33 },
    { str: "TEXIER", x: 402, y: 753, width: 25 },
    { str: "THOMAS TEXIER", x: 403, y: 628, width: 57 },
    { str: "87 RUE GALLIENI", x: 403, y: 619, width: 58 },
    { str: "92100 BOULOGNE BILLANCOURT", x: 403, y: 611, width: 112 },
    { str: "Date de commande :", x: 24, y: 641, width: 78 },
    { str: "19/12/2026", x: 105, y: 641, width: 40 },
    { str: "Date de livraison :", x: 24, y: 628, width: 69 },
    { str: "19/12/2026", x: 96, y: 628, width: 40 },
    { str: "Date de facturation :", x: 24, y: 615, width: 77 },
    { str: "19/12/2026", x: 105, y: 615, width: 40 },
    { str: "N° de commande :", x: 200, y: 641, width: 70 },
    { str: "759743210", x: 273, y: 641, width: 40 },
    { str: "N° de facture :", x: 200, y: 628, width: 54 },
    { str: "FOM3D02608319477", x: 258, y: 628, width: 77 },
    { str: "Identifiant client :", x: 200, y: 615, width: 66 },
    { str: "2991140", x: 269, y: 615, width: 31 },
    {
      str: "Carrefour Drive - SNC au capital de 40 000 Euros - ZI ROUTE DE PARIS 14120 MONDEVILLE",
      x: 23,
      y: 49,
      width: 254,
    },
    { str: `${pageNum} / ${totalPages}`, x: 524, y: 31, width: 16 },
  ];
  const lines = [
    "CARREFOUR DRIVE",
    "Date de commande : 19/12/2026 N° de commande : 759743210",
    "Date de livraison : 19/12/2026 N° de facture : FOM3D02608319477",
    "Date de facturation : 19/12/2026 Identifiant client : 2991140",
  ];
  return { items, lines };
}

function makeDriveTableHeader(y: number): PdfTextItem[] {
  return [
    { str: "Code EAN13", x: 34, y, width: 48 },
    { str: "Libellé", x: 189, y, width: 25 },
    { str: "Qté", x: 316, y: y + 5, width: 13 },
    { str: "Cdée", x: 313, y: y - 4, width: 20 },
    { str: "Qté", x: 346, y: y + 10, width: 13 },
    { str: "Livrée", x: 341, y, width: 24 },
    { str: "TVA%", x: 372, y, width: 23 },
    { str: "Prix Unit", x: 404, y: y + 5, width: 33 },
    { str: "HT", x: 415, y: y - 4, width: 11 },
    { str: "Prix Unit", x: 444, y: y + 10, width: 33 },
    { str: "TTC", x: 452, y, width: 16 },
    { str: "Remise TTC", x: 483, y: y + 5, width: 46 },
    { str: "Montant", x: 537, y: y + 5, width: 31 },
    { str: "TTC", x: 545, y: y - 4, width: 16 },
  ];
}

function makeDriveItemRow(
  y: number,
  ean: string,
  labelLines: Array<{ text: string; dy?: number }>,
  qtyOrdered: string,
  qtyDelivered: string,
  vat: string,
  unitHT: string,
  unitTTC: string,
  montantTTC: string
): PdfTextItem[] {
  const items: PdfTextItem[] = [{ str: ean, x: 22, y, width: 58 }];
  for (const l of labelLines) {
    items.push({ str: l.text, x: 98, y: y + (l.dy ?? 0), width: 160 });
  }
  items.push(
    { str: qtyOrdered, x: 321, y, width: 4 },
    { str: qtyDelivered, x: 351, y, width: 4 },
    { str: vat, x: 376, y, width: 16 },
    { str: unitHT, x: 412, y, width: 16 },
    { str: unitTTC, x: 452, y, width: 16 },
    { str: montantTTC, x: 545, y, width: 16 }
  );
  return items;
}

function buildCarrefourDriveFixture(): ExtractedPdfDocument {
  const h1 = makeCarrefourDriveHeader(1, 5);
  const p1Items: PdfTextItem[] = [
    ...h1.items,
    {
      str: "20 articles réceptionnés conformément à votre commande",
      x: 32,
      y: 518,
      width: 222,
    },
    ...makeDriveTableHeader(486),
    { str: "CONFORT DE LA MAISON", x: 24, y: 364, width: 100 },
    ...makeDriveItemRow(
      334,
      "9713236189234",
      [
        { text: "Sacs réutilisables consignés Drive", dy: 4 },
        { text: "Nb sac(s) livré(s) 1.0 / Nb sac(s) rendu(s) 0.0", dy: -5 },
      ],
      "6",
      "1",
      "20.0",
      "0.29",
      "0.35",
      "0.35"
    ),
    { str: "DROGUERIE", x: 24, y: 305, width: 48 },
    ...makeDriveItemRow(
      275,
      "3059945007527",
      [{ text: "Lessive liquide Laine et Soie WOOLITE" }],
      "1",
      "1",
      "20.0",
      "5.13",
      "6.15",
      "4.30"
    ),
    { str: "EPICERIE", x: 24, y: 246, width: 37 },
    ...makeDriveItemRow(
      216,
      "3560071243661",
      [
        { text: "Soupe Velouté Poireaux Pommes de Terre Bio", dy: 4 },
        { text: "CARREFOUR BIO", dy: -5 },
      ],
      "1",
      "1",
      "5.5",
      "2.17",
      "2.29",
      "2.29"
    ),
  ];

  const h2 = makeCarrefourDriveHeader(2, 5);
  const p2Items: PdfTextItem[] = [
    ...h2.items,
    ...makeDriveTableHeader(526),
    { str: "FRUITS ET LEGUMES", x: 24, y: 492, width: 83 },
    ...makeDriveItemRow(
      433,
      "3523680490222",
      [{ text: "Brocoli" }],
      "1",
      "1",
      "5.5",
      "1.13",
      "1.19",
      "1.19"
    ),
    {
      str: "0 article était indisponible et n'a pas été facturé",
      x: 32,
      y: 188,
      width: 180,
    },
    ...makeDriveTableHeader(159),
  ];

  // Page 3 duplicates the Drive bag row under the unavailable section and must be ignored
  const h3 = makeCarrefourDriveHeader(3, 5);
  const p3Items: PdfTextItem[] = [
    ...h3.items,
    ...makeDriveTableHeader(526),
    ...makeDriveItemRow(
      463,
      "9713236189234",
      [
        { text: "Sacs réutilisables consignés Drive", dy: 4 },
        { text: "Nb sac(s) livré(s) 1.0 / Nb sac(s) rendu(s) 0.0", dy: -5 },
      ],
      "6",
      "1",
      "20.0",
      "0.29",
      "0.35",
      "0.35"
    ),
  ];

  // Page 4 recap + two-column savings breakdown
  const h4 = makeCarrefourDriveHeader(4, 5);
  const p4Items: PdfTextItem[] = [
    ...h4.items,
    {
      str: "Récapitulatif de votre facture - 4 articles",
      x: 24,
      y: 522,
      width: 196,
    },
    { str: "Total des remises appliquées", x: 28, y: 233, width: 112 },
    { str: "1.85 €", x: 235, y: 233, width: 22 },
    { str: "Lessive liquide Laine et Soie WOOLITE", x: 29, y: 219, width: 141 },
    { str: "1.85 €", x: 235, y: 219, width: 22 },
    {
      str: "Total des remises créditées sur votre cagnotte",
      x: 303,
      y: 233,
      width: 177,
    },
    { str: "0.35 €", x: 517, y: 233, width: 22 },
    { str: "Brocoli", x: 304, y: 222, width: 24 },
    { str: "0.12 €", x: 518, y: 222, width: 22 },
    {
      str: "Soupe Velouté Poireaux Pommes de Terre Bio",
      x: 304,
      y: 152,
      width: 166,
    },
    { str: "0.23 €", x: 518, y: 152, width: 22 },
  ];
  const p4Lines = [
    ...h4.lines,
    "Récapitulatif de votre facture - 4 articles",
    "Total panier TTC (avant remises) 9.98 €",
    "Total TTC remise immédiate 1.85 €",
    "Code Promo - Remise 0.00 €",
    "Remboursement sac(s) consigné(s) 0 €",
    "Frais de livraison 0.00 €",
    "Montant Net payé (en euros) 8.13 €",
    "Code Promo - Cagnotte 0.00 €",
    "Payé par",
    "Fidélité 3.27 €",
    "Carte Bancaire 4.86 €",
    "Total 8.13 €",
  ];

  // Page 5 orphan repeat of "Total des remises appliquées"
  const h5 = makeCarrefourDriveHeader(5, 5);
  const p5Items: PdfTextItem[] = [
    ...h5.items,
    { str: "Total des remises appliquées", x: 28, y: 233, width: 112 },
    { str: "1.85 €", x: 235, y: 233, width: 22 },
  ];

  const allLines = [
    ...h1.lines,
    "Code EAN13 Libellé",
    ...h2.lines,
    ...h3.lines,
    ...p4Lines,
    ...h5.lines,
  ];
  return {
    pages: [
      { pageNumber: 1, items: p1Items, lines: h1.lines },
      { pageNumber: 2, items: p2Items, lines: h2.lines },
      { pageNumber: 3, items: p3Items, lines: h3.lines },
      { pageNumber: 4, items: p4Items, lines: p4Lines },
      { pageNumber: 5, items: p5Items, lines: h5.lines },
    ],
    allLines,
  };
}

async function main() {
  console.log("1. Testing Carrefour & Monoprix PDF parsers with deterministic fixtures...");

  const c1 = parseCarrefourFromDocument(
    buildCarrefourFixture({
      storeName: "CITY BOULOGNE_BILLANCOURT_BELLE_FEUILLE",
      dateStr: "01/11/2026 à 11h57",
      footerStr: "01.11.26 11:57 7837 3 358 2001",
      lines: [
        "5.5% SUCRINE BARQUETTE 1 x 1.99 1.99",
        "5.5% 1L LAIT S/LACT ML LA 1 x 1.85 1.85",
      ],
      fileName: "3-358-2001_ticket.pdf",
    }),
    "3-358-2001_ticket.pdf"
  );
  assert.equal(c1.retailer, "carrefour");
  assert.equal(c1.ticketKey, "3-358-1157");
  assert.equal(c1.items.length, 2);
  assert.equal(c1.totalPaid, 3.84);
  assert.ok(
    !c1.rawText.includes("9135720000200557654"),
    "Loyalty card must be masked"
  );

  const c2 = parseCarrefourFromDocument(
    buildCarrefourFixture({
      storeName: "MARKET BOULOGNE-BILLANCOURT",
      dateStr: "13/11/2026 à 20h01",
      footerStr: "13.11.26 20:01 7837 3 8993 1157",
      lines: [
        "5.5% FLT 1.5KG ORAN JUS 1 x 3.99 3.99",
        "Remise immédiate -0.50",
        "5.5% TOMATES GRAPPES 1 x 2.56 2.56",
        "0.886kg x 2.89€/kg",
        "5.5% LAVAZZA ORO 1KG 1 x 16.50 16.50",
        "Total avant remises 23.05",
        "Total Remises immédiates -0.50",
        "Total à payer 22.55",
        "1.65 € crédités sur votre compte",
        "AVANTAGES",
        "LAVAZZA ORO 1KG 1.65 €",
      ],
      fileName: "3-8993-1157_ticket.pdf",
    }),
    "3-8993-1157_ticket.pdf"
  );
  assert.equal(c2.totalPaid, 22.55);
  assert.equal(c2.loyaltyCredited, 1.65);
  const lavazzaCrf = c2.items.find((i) => i.rawLabel === "LAVAZZA ORO 1KG");
  assert.ok(lavazzaCrf);
  assert.equal(lavazzaCrf.netUnitPrice, 14.85);
  assert.equal(lavazzaCrf.weightKg, 1);
  console.log("  OK Carrefour parser verified");

  const monoDoc = buildMonoprixInvoiceFixture();
  const mono = parseMonoprixFromDocument(monoDoc, "monoprix_test.pdf");
  assert.equal(mono.retailer, "monoprix");
  assert.equal(mono.externalId, "monoprix-1156958913842");
  assert.equal(mono.items.length, 5);
  assert.equal(mono.globalDiscount, 3.47);
  assert.equal(mono.extraFees, 2);
  assert.equal(mono.totalPaid, 33.23);
  assert.ok(!mono.rawText.includes("Carol texier"), "Customer name must be masked");
  assert.ok(!mono.rawText.includes("87 Rue Gallieni"), "Address must be masked");
  console.log("  OK Monoprix parser verified");

  console.log("1b. Testing Carrefour Drive PDF parser (fixture & real file)...");
  const driveDoc = buildCarrefourDriveFixture();
  assert.equal(isCarrefourDriveDocument(driveDoc.allLines.join("\n")), true);
  const drive = parseCarrefourDriveFromDocument(
    driveDoc,
    "759743210_facture_fixture.pdf"
  );
  assert.equal(drive.retailer, "carrefour");
  assert.equal(drive.externalId, "carrefour-drive-FOM3D02608319477");
  assert.equal(drive.ticketKey, "759743210");
  assert.equal(drive.storeName, "CARREFOUR DRIVE 75016 PARIS");
  assert.equal(drive.items.length, 4);
  assert.equal(drive.totalBeforeDiscount, 9.98);
  assert.equal(drive.totalImmediateDiscount, 1.85);
  assert.equal(drive.totalPaid, 8.13);
  assert.equal(drive.loyaltyCredited, 0.35);
  assert.equal(drive.paymentMethod, "Fidélité 3.27 € · Carte Bancaire 4.86 €");
  const driveBag = drive.items.find((i) => i.externalCode === "9713236189234");
  assert.ok(driveBag);
  assert.equal(driveBag.rawLabel, "Sacs réutilisables consignés Drive");
  assert.equal(driveBag.quantity, 1);
  const driveWoolite = drive.items.find((i) => i.externalCode === "3059945007527");
  assert.ok(driveWoolite);
  assert.equal(driveWoolite.immediateDiscount, 1.85);
  assert.equal(driveWoolite.netUnitPrice, 4.3);
  const driveSoupe = drive.items.find((i) => i.externalCode === "3560071243661");
  assert.ok(driveSoupe);
  assert.equal(
    driveSoupe.rawLabel,
    "Soupe Velouté Poireaux Pommes de Terre Bio CARREFOUR BIO"
  );
  assert.equal(driveSoupe.loyaltyDiscount, 0.23);
  assert.equal(driveSoupe.netUnitPrice, 2.06);
  assert.ok(!drive.rawText.includes("TEXIER"), "Customer name must not be stored");
  assert.ok(!drive.rawText.includes("GALLIENI"), "Address must not be stored");
  assert.ok(!drive.rawText.includes("2991140"), "Client ID must not be stored");

  const realDrivePath = path.resolve(process.cwd(), "..", "759743210_facture.pdf");
  if (fs.existsSync(realDrivePath)) {
    const realDriveBuf = fs.readFileSync(realDrivePath);
    const realDrive = await parseReceiptPdf(
      realDriveBuf,
      "759743210_facture.pdf"
    );
    assert.equal(realDrive.retailer, "carrefour");
    assert.equal(realDrive.externalId, "carrefour-drive-FOM3D02608319477");
    assert.equal(realDrive.ticketKey, "759743210");
    assert.equal(realDrive.storeName, "CARREFOUR DRIVE 75016 PARIS");
    assert.equal(realDrive.items.length, 13);
    assert.equal(
      realDrive.items.reduce((s, it) => s + it.quantity, 0),
      20
    );
    assert.equal(realDrive.totalBeforeDiscount, 47.5);
    assert.equal(realDrive.totalImmediateDiscount, 1.85);
    assert.equal(realDrive.totalPaid, 45.65);
    assert.equal(realDrive.loyaltyCredited, 2.17);
    const sumLoyalty =
      Math.round(
        realDrive.items.reduce((s, it) => s + it.loyaltyDiscount, 0) * 100
      ) / 100;
    assert.equal(sumLoyalty, 2.17);
    const realWoolite = realDrive.items.find(
      (i) => i.externalCode === "3059945007527"
    );
    assert.ok(realWoolite);
    assert.equal(realWoolite.immediateDiscount, 1.85);
    assert.equal(realWoolite.netUnitPrice, 4.3);
    const realBag = realDrive.items.find(
      (i) => i.externalCode === "9713236189234"
    );
    assert.ok(realBag);
    assert.equal(realBag.rawLabel, "Sacs réutilisables consignés Drive");
    assert.equal(realBag.quantity, 1);
    assert.ok(!realDrive.rawText.includes("TEXIER"));
    assert.ok(!realDrive.rawText.includes("GALLIENI"));
    assert.ok(!realDrive.rawText.includes("2991140"));
    console.log("  OK real ../759743210_facture.pdf auto-detected & parsed cleanly");
  }
  console.log("  OK Carrefour Drive parser verified");

  console.log("2. Testing Amazon pack extraction & GDPR ZIP/CSV parser...");
  const pkgLot = extractPackageMetrics("Lot de 6 x 250g Café Moulu (1,5 kg)", 1);
  assert.equal(pkgLot.weightKg, 1.5);
  assert.equal(pkgLot.unitType, "kg");

  const zipBuffer = Buffer.from(buildAmazonZipFixture());
  const amzParsed = parseAmazonGdprFiles([
    { name: "amazon-orders-gdpr.zip", buffer: zipBuffer },
  ]);
  assert.equal(amzParsed.stats.cancelledExcludedCount, 1);
  assert.equal(amzParsed.stats.nonEurExcludedCount, 1);
  assert.equal(amzParsed.stats.returnedItemsExcludedCount, 1);
  assert.equal(amzParsed.receipts.length, 2);

  const ord1 = amzParsed.receipts.find(
    (r) => r.ticketKey === "405-1111111-1111111"
  );
  assert.ok(ord1);
  assert.equal(ord1.retailer, "amazon");
  assert.equal(ord1.externalId, "amazon-405-1111111-1111111");
  assert.equal(ord1.extraFees, 2.99);
  assert.equal(ord1.totalImmediateDiscount, 1.5);
  assert.equal(ord1.totalPaid, 26.81);
  assert.ok(!ord1.rawText.includes("Rue de la Paix"), "Shipping address must not be stored");
  assert.ok(!ord1.rawText.includes("4242"), "Card last 4 digits must not be stored");
  assert.ok(ord1.paymentMethod && !ord1.paymentMethod.includes("4242"));

  const lavazzaAmz = ord1.items.find((i) => i.externalCode === "B08LAVAZZA");
  assert.ok(lavazzaAmz);
  assert.equal(lavazzaAmz.unitPrice, 14.77);
  assert.equal(lavazzaAmz.netUnitPrice, 13.27);
  assert.equal(lavazzaAmz.weightKg, 1);

  const volvicAmz = ord1.items.find((i) => i.externalCode === "B09VOLVIC6");
  assert.ok(volvicAmz);
  assert.equal(volvicAmz.volumeL, 9);
  assert.equal(volvicAmz.unitType, "L");
  console.log("  OK Amazon GDPR ZIP/CSV parser verified");

  console.log("2a. Testing 2026 Amazon Privacy Central Your Orders.zip layout...");
  const zip2026Buffer = Buffer.from(buildAmazon2026ZipFixture());
  const amz2026 = parseAmazonGdprFiles([
    { name: "Your Orders.zip", buffer: zip2026Buffer },
  ]);
  assert.equal(amz2026.stats.cancelledExcludedCount, 1);
  assert.equal(amz2026.stats.returnedItemsExcludedCount, 2);
  assert.equal(amz2026.receipts.length, 1);
  assert.equal(amz2026.receipts[0].ticketKey, "406-1111111-2222222");
  assert.equal(amz2026.receipts[0].totalPaid, 19.9);
  assert.equal(amz2026.receipts[0].totalImmediateDiscount, 1);
  assert.equal(amz2026.receipts[0].items[0].weightKg, 1);
  assert.ok(!amz2026.receipts[0].rawText.includes("10 Rue Demo"));
  assert.ok(!amz2026.receipts[0].rawText.includes("9876"));

  const realZipPath = path.resolve(process.cwd(), "..", "Your Orders.zip");
  if (fs.existsSync(realZipPath)) {
    const realZipBuf = fs.readFileSync(realZipPath);
    const realZipParsed = parseAmazonGdprFiles([
      { name: "Your Orders.zip", buffer: realZipBuf },
    ]);
    assert.ok(realZipParsed.receipts.length > 100);
    assert.ok(
      realZipParsed.receipts.every(
        (r) =>
          Number.isFinite(r.totalPaid) &&
          r.items.every((it) => Number.isFinite(it.netUnitPrice))
      )
    );
    console.log(
      `  OK real ../Your Orders.zip parsed (${realZipParsed.receipts.length} orders)`
    );
  }
  console.log("  OK 2026 Amazon Your Orders.zip layout verified");

  console.log("2b. Testing Amazon.fr PDF invoice parser...");
  const amzPdf1 = parseAmazonFromDocument(buildAmazonPdfFixture(), "invoice.pdf");
  assert.equal(amzPdf1.retailer, "amazon");
  assert.equal(amzPdf1.externalId, "amazon-inv-DE6004SK15TEST");
  assert.equal(amzPdf1.ticketKey, "406-0800588-8827529");
  assert.equal(amzPdf1.totalPaid, 54.9);
  assert.equal(amzPdf1.extraFees, 0);
  assert.equal(amzPdf1.items.length, 1);
  assert.equal(amzPdf1.items[0].externalCode, "B071GL49J6");
  assert.equal(amzPdf1.items[0].vatRate, 5.5);
  assert.ok(
    amzPdf1.items[0].rawLabel.includes("Bouteille en Plastique Gris Granite") &&
      !amzPdf1.items[0].rawLabel.includes("ASIN:")
  );
  assert.ok(!amzPdf1.rawText.includes("JEAN DUPONT"), "Customer name must not be stored");
  assert.ok(!amzPdf1.rawText.includes("12 RUE DEMO"), "Address must not be stored");

  const amzPdf2 = parseAmazonFromDocument(
    buildAmazonMultiItemPdfFixture(),
    "invoice-multi.pdf"
  );
  assert.equal(amzPdf2.items.length, 1);
  assert.equal(amzPdf2.items[0].externalCode, "B09VOLVIC6");
  assert.equal(amzPdf2.items[0].immediateDiscount, 0.82);
  assert.equal(amzPdf2.items[0].netTotalPrice, 7.36);
  assert.equal(amzPdf2.items[0].volumeL, 18);
  assert.equal(amzPdf2.extraFees, 2.99);
  assert.equal(amzPdf2.totalPaid, 10.35);

  const realInvoicePath = path.join(process.cwd(), "invoice.pdf");
  if (fs.existsSync(realInvoicePath)) {
    const realBuf = fs.readFileSync(realInvoicePath);
    const realAmz = await parseReceiptPdf(realBuf, "invoice.pdf");
    assert.equal(realAmz.retailer, "amazon");
    assert.equal(realAmz.ticketKey, "406-0800588-8827529");
    assert.equal(realAmz.externalId, "amazon-inv-DE6004SK15OO1U");
    assert.equal(realAmz.items.length, 1);
    assert.equal(realAmz.items[0].externalCode, "B071GL49J6");
    assert.equal(realAmz.items[0].vatRate, 5.5);
    assert.equal(realAmz.totalPaid, 54.9);
    assert.ok(!realAmz.rawText.includes("GALLIENI"), "Address must not be stored");
    assert.ok(!realAmz.rawText.includes("3kB6B4IbOEBU1JboDTpn"), "Payment ref must not be stored");
    console.log("  OK real invoice.pdf auto-detected & parsed cleanly");
  }
  console.log("  OK Amazon PDF parser verified");

  console.log("3. Testing DB insertion, Amazon import API preview/import/dedup, and ASIN grouping...");
  await ensureDbInitialized();

  await insertParsedReceiptIfNew(c1, "local_seed");
  await insertParsedReceiptIfNew(c2, "local_seed");
  await insertParsedReceiptIfNew(mono, "pdf_upload");

  const dupPdf = await insertParsedReceiptIfNew(c1, "local_seed");
  assert.equal(dupPdf.inserted, false);
  assert.equal(dupPdf.skipped, true);

  // Test inserting & deduplicating Amazon PDF invoice, then clean up before backup count checks
  const amzPdfIns = await insertParsedReceiptIfNew(amzPdf1, "pdf_upload");
  assert.equal(amzPdfIns.inserted, true);
  assert.ok(amzPdfIns.receiptId !== null);
  const amzPdfDup = await insertParsedReceiptIfNew(amzPdf1, "pdf_upload");
  assert.equal(amzPdfDup.inserted, false);
  assert.equal(amzPdfDup.skipped, true);
  await deleteReceiptRoute(
    new NextRequest(`http://localhost:3000/api/receipts/${amzPdfIns.receiptId}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id: String(amzPdfIns.receiptId) }) }
  );

  // Preview Amazon ZIP via API
  const previewFd = new FormData();
  previewFd.append("mode", "preview");
  previewFd.append(
    "files",
    new File([new Uint8Array(zipBuffer)], "amazon-orders-gdpr.zip", {
      type: "application/zip",
    })
  );
  const amzPreviewRes = await postImportAmazonRoute(
    new NextRequest("http://localhost:3000/api/receipts/import-amazon", {
      method: "POST",
      body: previewFd,
    })
  );
  assert.equal(amzPreviewRes.status, 200);
  const amzPreviewJson = (await amzPreviewRes.json()) as {
    summary: { newOrdersCount: number; alreadyImportedCount: number };
    orders: Array<{ externalId: string; alreadyImported: boolean }>;
  };
  assert.equal(amzPreviewJson.summary.newOrdersCount, 2);
  assert.equal(amzPreviewJson.summary.alreadyImportedCount, 0);

  // Import Amazon orders via API
  const importFd = new FormData();
  importFd.append("mode", "import");
  importFd.append(
    "selectedExternalIds",
    JSON.stringify(amzPreviewJson.orders.map((o) => o.externalId))
  );
  importFd.append(
    "files",
    new File([new Uint8Array(zipBuffer)], "amazon-orders-gdpr.zip", {
      type: "application/zip",
    })
  );
  const amzImportRes = await postImportAmazonRoute(
    new NextRequest("http://localhost:3000/api/receipts/import-amazon", {
      method: "POST",
      body: importFd,
    })
  );
  assert.equal(amzImportRes.status, 200);
  const amzImportJson = (await amzImportRes.json()) as {
    insertedCount: number;
    skippedCount: number;
  };
  assert.equal(amzImportJson.insertedCount, 2);
  assert.equal(amzImportJson.skippedCount, 0);

  // Re-preview & re-import same archive: already imported orders must be flagged and skipped
  const previewFd2 = new FormData();
  previewFd2.append("mode", "preview");
  previewFd2.append(
    "files",
    new File([new Uint8Array(zipBuffer)], "amazon-orders-gdpr.zip", {
      type: "application/zip",
    })
  );
  const amzPreview2Res = await postImportAmazonRoute(
    new NextRequest("http://localhost:3000/api/receipts/import-amazon", {
      method: "POST",
      body: previewFd2,
    })
  );
  assert.equal(amzPreview2Res.status, 200);
  const amzPreview2Json = (await amzPreview2Res.json()) as {
    summary: { newOrdersCount: number; alreadyImportedCount: number };
    orders: Array<{ alreadyImported: boolean }>;
  };
  assert.equal(amzPreview2Json.summary.newOrdersCount, 0);
  assert.equal(amzPreview2Json.summary.alreadyImportedCount, 2);
  assert.ok(amzPreview2Json.orders.every((o) => o.alreadyImported));

  const importFd2 = new FormData();
  importFd2.append("mode", "import");
  importFd2.append(
    "files",
    new File([new Uint8Array(zipBuffer)], "amazon-orders-gdpr.zip", {
      type: "application/zip",
    })
  );
  const amzImport2Res = await postImportAmazonRoute(
    new NextRequest("http://localhost:3000/api/receipts/import-amazon", {
      method: "POST",
      body: importFd2,
    })
  );
  assert.equal(amzImport2Res.status, 200);
  const amzImport2Json = (await amzImport2Res.json()) as {
    insertedCount: number;
    skippedCount: number;
  };
  assert.equal(amzImport2Json.insertedCount, 0);
  assert.equal(amzImport2Json.skippedCount, 2);

  // Verify ASIN grouping merges both orders into 1 product with purchaseCount === 2
  const amzProdRes = await getProductsRoute(
    new NextRequest("http://localhost:3000/api/products?retailer=amazon&q=B08LAVAZZA")
  );
  assert.equal(amzProdRes.status, 200);
  const amzProdJson = (await amzProdRes.json()) as {
    products: Array<{
      externalCode: string | null;
      purchaseCount: number;
      allRawLabels: string[];
    }>;
  };
  assert.equal(amzProdJson.products.length, 1);
  assert.equal(amzProdJson.products[0].externalCode, "B08LAVAZZA");
  assert.equal(amzProdJson.products[0].purchaseCount, 2);
  assert.equal(amzProdJson.products[0].allRawLabels.length, 2);
  console.log("  OK Amazon preview/import/dedup + ASIN grouping verified");

  console.log("4. Testing 3-retailer auto-suggestions, 3-way duels & dismiss...");
  const allProducts = await listAggregatedProducts();
  const existingComps = await listComparisonsWithPrices(allProducts);
  const suggestions = computeSuggestedMatches(allProducts, existingComps);

  const crfMonoSug = suggestions.find(
    (s) =>
      s.retailerA === "carrefour" &&
      s.retailerB === "monoprix" &&
      s.productA.rawLabel === "SUCRINE BARQUETTE"
  );
  assert.ok(crfMonoSug, "Should suggest SUCRINE BARQUETTE <-> Cœur de Sucrine x3");

  const amzSug = suggestions.find(
    (s) =>
      (s.retailerA === "amazon" || s.retailerB === "amazon") &&
      (s.productA.externalCode === "B08LAVAZZA" ||
        s.productB.externalCode === "B08LAVAZZA" ||
        s.productA.externalCode === "B09VOLVIC6" ||
        s.productB.externalCode === "B09VOLVIC6")
  );
  assert.ok(amzSug, "Should generate cross-retailer suggestion involving Amazon");

  // Create a 3-way duel
  const createRes = await postComparisonRoute(
    new NextRequest("http://localhost:3000/api/comparisons", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Café Lavazza Grains 1kg",
        compareMode: "per_kg_or_l",
        carrefourLabels: ["LAVAZZA ORO 1KG"],
        monoprixLabels: ["Lavazza Espresso Grains 1kg"],
        amazonLabels: [
          "Lavazza Qualita Oro Café en Grains Paquet 1kg (Nouveau format)",
        ],
      }),
    })
  );
  assert.equal(createRes.status, 201);
  const createdJson = (await createRes.json()) as { id: number };

  const getCompRes = await getComparisonsRoute(
    new NextRequest("http://localhost:3000/api/comparisons")
  );
  assert.equal(getCompRes.status, 200);
  const getCompJson = (await getCompRes.json()) as {
    comparisons: Array<{
      id: number;
      net: {
        winner: string;
        carrefourPrice: number | null;
        monoprixPrice: number | null;
        amazonPrice: number | null;
      };
    }>;
  };
  const duel3Way = getCompJson.comparisons.find((c) => c.id === createdJson.id);
  assert.ok(duel3Way);
  assert.equal(duel3Way.net.winner, "amazon");
  assert.equal(duel3Way.net.carrefourPrice, 14.85);
  assert.ok(duel3Way.net.amazonPrice !== null && duel3Way.net.amazonPrice < 14.85);

  const patchRes = await patchComparisonRoute(
    new NextRequest(`http://localhost:3000/api/comparisons/${createdJson.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Lavazza 1kg (3 enseignes)" }),
    }),
    { params: Promise.resolve({ id: String(createdJson.id) }) }
  );
  assert.equal(patchRes.status, 200);

  // Dismiss a suggestion involving Amazon
  if (amzSug) {
    const dismissRes = await postDismissSuggestionRoute(
      new NextRequest("http://localhost:3000/api/comparisons/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          retailerA: amzSug.retailerA,
          labelA: amzSug.productA.rawLabel,
          retailerB: amzSug.retailerB,
          labelB: amzSug.productB.rawLabel,
        }),
      })
    );
    assert.equal(dismissRes.status, 200);

    const afterDismissRes = await getComparisonsRoute(
      new NextRequest("http://localhost:3000/api/comparisons")
    );
    const afterDismissJson = (await afterDismissRes.json()) as {
      suggestions: Array<{
        retailerA: string;
        retailerB: string;
        productA: { rawLabel: string };
        productB: { rawLabel: string };
      }>;
    };
    const stillSuggested = afterDismissJson.suggestions.find(
      (s) =>
        s.retailerA === amzSug.retailerA &&
        s.retailerB === amzSug.retailerB &&
        s.productA.rawLabel === amzSug.productA.rawLabel &&
        s.productB.rawLabel === amzSug.productB.rawLabel
    );
    assert.equal(stillSuggested, undefined, "Dismissed Amazon suggestion must stay hidden");
  }

  console.log("5. Testing .json.gz export & import (preserving Amazon, ASIN, 3-way duels)...");
  const listBeforeBackup = await listReceipts(true);
  assert.equal(listBeforeBackup.receipts.length, 5);
  assert.equal(listBeforeBackup.stats.carrefourCount, 2);
  assert.equal(listBeforeBackup.stats.monoprixCount, 1);
  assert.equal(listBeforeBackup.stats.amazonCount, 2);

  const exportRes = await getBackupExportRoute(
    new NextRequest("http://localhost:3000/api/backup/export")
  );
  assert.equal(exportRes.status, 200);
  const gzipBytes = Buffer.from(await exportRes.arrayBuffer());

  const makeBackupFormRequest = (
    fileBytes: Buffer,
    dryRun: boolean,
    mode: "merge" | "replace"
  ) => {
    const fd = new FormData();
    fd.append(
      "file",
      new File([new Uint8Array(fileBytes)], "backup.json.gz", {
        type: "application/gzip",
      })
    );
    fd.append("dryRun", dryRun ? "true" : "false");
    fd.append("mode", mode);
    return new NextRequest("http://localhost:3000/api/backup/import", {
      method: "POST",
      body: fd,
    });
  };

  const previewBackupRes = await postBackupImportRoute(
    makeBackupFormRequest(gzipBytes, true, "merge")
  );
  assert.equal(previewBackupRes.status, 200);

  const replaceRes = await postBackupImportRoute(
    makeBackupFormRequest(gzipBytes, false, "replace")
  );
  assert.equal(replaceRes.status, 200);
  const replaceJson = (await replaceRes.json()) as {
    report: { insertedReceipts: number };
  };
  assert.equal(replaceJson.report.insertedReceipts, 5);

  const afterReplace = await listReceipts(true);
  assert.equal(afterReplace.stats.amazonCount, 2);
  const restoredAmz = afterReplace.receipts.find((r) => r.retailer === "amazon");
  assert.ok(restoredAmz?.items?.some((it) => Boolean(it.externalCode)));

  // Clean up test duel & dismissed suggestion
  await deleteComparisonRoute(
    new NextRequest(`http://localhost:3000/api/comparisons/${createdJson.id}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id: String(createdJson.id) }) }
  );
  if (amzSug) {
    await undismissSuggestion(
      amzSug.retailerA,
      amzSug.productA.rawLabel,
      amzSug.retailerB,
      amzSug.productB.rawLabel
    ).catch(() => {});
  }

  // Test receipts & notes endpoints
  const recRes = await getReceiptsRoute(
    new NextRequest("http://localhost:3000/api/receipts?includeItems=true")
  );
  assert.equal(recRes.status, 200);
  const noteSetRes = await postProductNoteRoute(
    new NextRequest("http://localhost:3000/api/products/note", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rawLabel: "1L LAIT S/LACT ML LA",
        monoprixPrice: 3.1,
      }),
    })
  );
  assert.equal(noteSetRes.status, 200);

  const delRecRes = await deleteReceiptRoute(
    new NextRequest(`http://localhost:3000/api/receipts/${afterReplace.receipts[0].id}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id: String(afterReplace.receipts[0].id) }) }
  );
  assert.equal(delRecRes.status, 200);

  console.log("ALL CARREFOUR + MONOPRIX + AMAZON PARSER, DB, BACKUP & 3-WAY DUEL CHECKS PASSED!");
}

main()
  .then(async () => {
    await closeDb();
    if (createdTempPgDir) {
      fs.rmSync(tempPgDir, { recursive: true, force: true });
    }
    process.exit(0);
  })
  .catch(async (err) => {
    console.error("Verification failed:", err);
    await closeDb().catch(() => {});
    if (createdTempPgDir) {
      fs.rmSync(tempPgDir, { recursive: true, force: true });
    }
    process.exit(1);
  });
