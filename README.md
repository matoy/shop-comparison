# Mes Courses — Comparateur Carrefour · Monoprix · Amazon

[![CI dev](https://github.com/matoy/shop-comparison/actions/workflows/ci-dev-to-main.yml/badge.svg?branch=dev)](https://github.com/matoy/shop-comparison/actions/workflows/ci-dev-to-main.yml)
[![CI main](https://github.com/matoy/shop-comparison/actions/workflows/ci-dev-to-main.yml/badge.svg?branch=main)](https://github.com/matoy/shop-comparison/actions/workflows/ci-dev-to-main.yml)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Drizzle_ORM-4169E1?logo=postgresql&logoColor=white)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

Application web **Next.js (App Router) + PostgreSQL (Drizzle ORM)** pour centraliser vos **tickets de caisse Carrefour**, vos **factures PDF Monoprix Courses** et vos **commandes Amazon (Export RGPD)** afin de comparer vos prix nets réels (remises immédiates, -10% Club Carrefour, -10% abonnement M+ et coupons/remises Amazon inclus).

## Fonctionnalités

- **Import PDF auto-détecté (Carrefour · Monoprix · Amazon)** :
  - **Carrefour** : extraction du magasin, articles, poids vrac (`€/kg`), remises immédiates, cagnotte -10% Club et masquage automatique du numéro de carte de fidélité.
  - **Monoprix.fr Courses** : extraction du tableau multi-lignes, promos unitaires, répartition au prorata de la **remise abonnement M+ (-10%)** sur chaque produit, calcul des prix au kg/L, frais de préparation/consignes séparés, et masquage des données personnelles.
  - **Amazon.fr (Factures PDF)** : depuis *Vos commandes → Facture*, glissez-déposez directement vos factures PDF Amazon (`invoice.pdf`) : extraction des articles, ASIN, TVA, remises, frais d'expédition séparés et exclusion de toute donnée personnelle (nom, adresse, référence de paiement).
- **Import en masse Amazon (Export RGPD officiel `.zip` ou `.csv`)** :
  - Décompression du `.zip` directement dans le navigateur (compatibilité Vercel Hobby).
  - Aperçu interactif avant import avec filtre par date, recherche produit/commande et sélection/décochage.
  - Exclusion automatique des commandes **annulées**, des devises **hors EUR**, et des **articles retournés** (`Return Requests.csv` / `Refund Details.csv` / `Retail.OrdersReturned.*.csv`).
  - Déduplication stricte par numéro de commande (`amazon-<Order ID>`) : les commandes déjà importées sont automatiquement marquées « Déjà en base » et ignorées lors des imports ultérieurs.
  - Regroupement par **ASIN** dans le catalogue et lien direct vers la fiche `amazon.fr/dp/<ASIN>`.
- **Comparateur multi-enseignes (Carrefour vs Monoprix vs Amazon)** :
  - Associez les produits équivalents entre 2 ou 3 enseignes (avec suggestions automatiques sur toutes les paires), comparez à l'unité ou au **kg / litre**, et identifiez l'enseigne la moins chère.
- **Catalogue & Recherche unifiée** :
  - Recherche instantanée multi-mots insensible aux accents, ASIN et abréviations Carrefour (`ORAN` → `ORANGE`, `S/LACT` → `SANS LACTOSE`, `DCH` → `DOUCHE`, etc.) avec filtre par enseigne.
- **Mes Tickets, Factures & Commandes** :
  - Historique chronologique par enseigne et magasin avec détail complet des remises et frais de livraison.
- **Sauvegarde & Restauration compressée (`.json.gz`)** :
  - Export complet de la base (documents, articles + ASIN, notes, duels 3 enseignes, suggestions ignorées, texte anonymisé) compressé en `.json.gz`.
  - Import avec aperçu préalable (*dry-run*), mode **Fusion** (sans perte) ou **Remplacement complet**.

---

## Importer vos achats Amazon (Facture PDF ou Export RGPD)

- **Au fil de l'eau (le plus simple)** : sur **amazon.fr → Vos commandes → Facture**, téléchargez la facture PDF et déposez-la directement dans **Importer des achats → PDF (Carrefour · Monoprix · Amazon)**. L'outil reconnaît automatiquement le format Amazon, extrait les articles/ASIN, isole les frais de livraison et ignore vos coordonnées personnelles.
- **Pour tout votre historique en masse (Export RGPD officiel)** : Amazon fournit également un export complet et gratuit via son portail de confidentialité (**RGPD — Demander mes données**).

### Mode opératoire pas-à-pas

1. Connectez-vous à votre compte sur **[amazon.fr](https://www.amazon.fr)**.
2. Ouvrez **Compte et listes** → **Votre compte**, puis cliquez sur **Demander mes données** dans la section *Gérer vos données* (ou accédez à `https://www.amazon.fr/hz/privacy-central/data-requests/preview.html`).
3. Dans le menu déroulant *« Sélectionnez les données que vous souhaitez recevoir »*, choisissez uniquement **Vos commandes** *(évite de générer une archive géante inutile et accélère le traitement)*.
4. Cliquez sur **Envoyer la demande**, puis **cliquez sur le lien de confirmation** reçu par e-mail.
5. Amazon prépare l'archive (généralement entre quelques heures et 1–3 jours) et vous envoie un lien de téléchargement. Téléchargez le fichier `.zip`.
6. Dans **Mes Courses**, cliquez sur **Importer des achats** → onglet **Amazon (Export RGPD)** :
   - Déposez directement l'archive `.zip` (ou les fichiers `Order History.csv` / `Retail.OrderHistory.*.csv` extraits).
   - Seuls les fichiers utiles sont lus localement dans votre navigateur (aucune adresse postale, nom de destinataire ni numéro de carte bancaire n'est enregistré en base).
   - Utilisez les filtres de l'aperçu (date *Depuis le*, recherche, cases à cocher) puis cliquez sur **Importer**.
7. **Imports réguliers ultérieurs** : lorsque vous refaites une demande RGPD quelques semaines/mois plus tard, redéposez simplement la nouvelle archive `.zip`. Toutes les commandes déjà importées sont automatiquement détectées comme **« Déjà en base »** et ignorées sans créer de doublons.

---

## Démarrage en local

```bash
npm install
npm run dev
```

Sans variable `DATABASE_URL`, l'application démarre automatiquement avec **PGlite** (PostgreSQL embarqué) et importe les éventuels fichiers `.pdf` présents à la racine (ignorés par `.gitignore`).

## Déploiement sur Vercel Hobby + Neon PostgreSQL

1. Créez une base **Neon Postgres** (depuis l'onglet *Storage* sur Vercel ou sur neon.tech).
2. Configurez les variables d'environnement sur Vercel :
   - `DATABASE_URL` : votre URL PostgreSQL Neon (`postgresql://...`).
   - `APP_PASSWORD` : mot de passe pour verrouiller l'accès à l'interface web.
   - `AUTH_SECRET` *(optionnel)* : chaîne aléatoire pour signer les cookies de session.
3. Déployez sur Vercel : les tables et colonnes PostgreSQL sont créées/migrées automatiquement au premier démarrage.

## Workflow Git & CI/CD (GitHub Actions)

Le dépôt utilise un workflow automatisé [`.github/workflows/ci-dev-to-main.yml`](.github/workflows/ci-dev-to-main.yml) :

1. Tout développement est commité et poussé sur la branche `dev`.
2. À chaque `push` sur `dev` (et sur les Pull Requests vers `main`), la CI exécute :
   - `npx tsc --noEmit` (vérification TypeScript)
   - `npm run verify:parser` (tests unitaires & API autonomes sur PGlite temporaire : Carrefour, Monoprix, Amazon RGPD, duels 3 enseignes, backup `.json.gz`)
   - `npm run build` (build Next.js complet)
3. Si la CI réussit sur `dev`, le workflow crée automatiquement une PR `dev → main` (si elle n'existe pas déjà) et lance directement le **merge** dans `main` sans approbation manuelle (en conservant la branche `dev`).

### Prérequis de configuration GitHub (une seule fois)
Aucune approbation de PR n'est nécessaire. Il faut uniquement autoriser GitHub Actions à ouvrir la PR :
- **Settings → Actions → General → Workflow permissions** : cochez *Read and write permissions* et *Allow GitHub Actions to create and approve pull requests* (cette case combinée sur GitHub est indispensable rien que pour *créer* la PR via `GITHUB_TOKEN`).

## Vérification locale

```bash
npx tsc --noEmit
npm run verify:parser
npm run build
```
