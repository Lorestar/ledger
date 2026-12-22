# Ledger

A lightweight, offline-first personal transactions ledger built with vanilla HTML, CSS, and JavaScript. Runs in both Android and desktop browsers with zero external dependencies.

## Features
- **Local-only storage:** All data stays privately on your device in IndexedDB (with automatic `localStorage` fallback).
- **Transactions:** Expense/Income toggle, date (with year), amount, description, vendor autocomplete, managed bank accounts, hierarchical **Category → Sub-category**, and optional notes.
- **Search & Filter:** Live search (with optional amount matching toggle) plus filters for account, type, category, sub-category, and date range.
- **Multi-select Bulk Actions:** Select multiple transactions to bulk-edit fields or bulk-delete.
- **Display Preferences:** 3 row thickness settings (*Compact*, *Normal*, *Comfortable*), inline notes toggle, and customizable currency symbol.
- **Backup & Export:** Export to CSV or full JSON backup/restore (merge or replace).
- **Installable PWA:** Works offline and supports **Add to Home screen** on Android Chrome.

## Files
- `index.html` — Self-contained application
- `manifest.json` — PWA web app manifest
- `sw.js` — Offline-first service worker
- `icon.svg` — App icon
