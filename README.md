# Clear Path Ledger

A lightweight, offline-first personal transactions and budget tracker built with vanilla HTML, CSS, and JavaScript. Runs in both Android and desktop browsers with zero external dependencies.

## Features
- **Local-only storage:** All data stays privately on your device in IndexedDB (with automatic `localStorage` fallback).
- **Transactions:** Expense/Income toggle, date (with year), amount, description, vendor autocomplete, managed bank accounts, hierarchical **Category → Sub-category**, and optional notes.
- **Budgets:** Category and sub-category monthly budgets with Fixed (`$`), `% of income`, and `% of remainder` allocations, previous-month carryover with 1-click guarded rollover, live transaction tracking, and progress bars.
- **Search & Filter:** Live search (with optional amount matching toggle) plus filters for account, type, category, sub-category, and date range.
- **Multi-select Bulk Actions:** Select multiple transactions to bulk-edit fields or bulk-delete.
- **Raw Data Inspector:** Transparent tabular view of all saved transactions, accounts, budgets, and settings.
- **Display Preferences & Backup:** 3 row thickness settings (*Compact*, *Normal*, *Comfortable*), inline notes toggle, customizable currency symbol, CSV/JSON export & import, and guarded data reset.
- **Installable PWA:** Works offline and supports **Add to Home screen** on Android Chrome.

## Files
- `index.html` — Self-contained application
- `manifest.json` — PWA web app manifest
- `sw.js` — Offline-first service worker
- `icon.svg` — App icon
