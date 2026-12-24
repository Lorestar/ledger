# Clear Path Ledger (`v2.0.0`)

A lightweight, offline-first, light-mode personal finance and 3-level budget web app built with **100% vanilla HTML, CSS, and JavaScript** — zero dependencies, zero build tools, works on Android, desktop browsers, GitHub Pages, a local NAS, or double-clicked directly from disk (`file://`).

## File Architecture

| File | Responsibility |
|---|---|
| `index.html` | Semantic page layout, 4 tabs (`Welcome`, `Transactions`, `Budgets`, `Raw Data`), and 4 native `<dialog>` modals |
| `styles.css` | Light-mode design tokens (`:root`), responsive mobile/desktop layout, and compact/details styles |
| `js/utils.js` | Shared `window.CPL` namespace, constants, exact integer-cents math, date helpers, and XSS-safe DOM helpers |
| `js/db.js` | Clean-slate relational **IndexedDB v2** (`clear_path_ledger_v2`) with 7 flat tables, `localStorage` fallback, and `O(1)` in-memory `Map` indexes |
| `js/budget.js` | Memoized 3-level two-pass budget engine (`Category → Sub-category → Budget Item`), weekly (`×365.25÷7÷12`) / monthly / yearly periods, rollover, and zero-dependency SVG Donut + Bar chart |
| `js/csv.js` | RFC 4180 CSV parser & formula-safe exporter (bank statements & app exports) plus Schema v2 JSON backup import/export |
| `js/app.js` | Fast search/filtering, active-view rendering with progressive pagination, multi-select bulk edit, and event delegation |
| `sw.js` | Service Worker (`ledger-v14`) for full offline PWA support |
| `manifest.json` & `icon.svg` | PWA metadata and Clear Path Ledger icon |

## Relational Database Schema (`clear_path_ledger_v2`)

All money values are stored as exact **integer cents** and records link via stable prefixed **IDs** (`acc_`, `cat_`, `sub_`, `bud_`, `tx_`) so renaming any account, category, sub-category, or budget is a single-record update:

1. `accounts` — `{ id, name, sortOrder }`
2. `categories` — `{ id, name, description, sortOrder }`
3. `subcategories` — `{ id, categoryId, name, description, sortOrder }`
4. `budgets` — `{ id, subcategoryId, accountId, name, description, allocType, allocPeriod, allocCents, allocPct, defaultPrevCents, sortOrder }`
5. `months` — `{ ym, incomeCents, prevBalancesCents }`
6. `transactions` *(indexed by `date`, `accountId`, `budgetId`)* — `{ id, date, type, amountCents, description, vendor, accountId, categoryId, subcategoryId, budgetId, notes, createdAt, updatedAt }`
7. `settings` — `{ key, value }`
