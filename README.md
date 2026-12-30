# Clear Path Ledger (`v2.23.0`)

A lightweight, offline-first, light-mode personal finance and 4-level budget web app built with **100% vanilla HTML, CSS, and JavaScript** — zero dependencies, zero build tools, works on Android, desktop browsers, GitHub Pages, a local NAS, or double-clicked directly from disk (`file://`).

## Key Features

- **Transactions**: Weekday-grouped date headers with multi-item day subtotals, bold customizable left-side vendor circle icons (border, background & letter colors editable via color picker or hex code in Settings → Vendors), budget-item-only display (`Budget Item › Sub-budget`) with a `Full path` toggle (`Category › Sub-category › Budget Item › Sub-budget`), optional covered-by account & date tracking (`DD/MM X > Y`), optional account short forms toggled onto transaction & covered-by pills, multi-select Account, Category, and Sub-category filter pills (with an `Include covered by` toggle), searchable multi-select **Budget Item / Sub-budget filter autocomplete** (smart hierarchical narrowing), searchable **Budget Item & Sub-budget autocomplete** (auto-fills Category, Sub-category, Sub-budget & allocated-account badge) and **sub-budget / budget-item-scoped Description autofill** (prioritizes previous descriptions used on the same sub-budget, then the parent budget item, ranked by match, frequency & recency) in Add/Edit Transaction, dismissible active filter chips, yellow `⚑ Highlight` flags, `⇄ Transfer only` tagging, bulk edit/delete (including Sub-budget), and `/` (search) + `n` (new transaction) desktop shortcuts.
- **4-Level Budgets**: `Category → Sub-category → Budget Item → Sub-budget Item` (globally unique Budget Item names; per-parent unique Sub-budget names). Budget Items drive bank account allocation, Fixed (weekly `×365.25÷84`, monthly, yearly `÷12`), `% of income`, and `% of remainder` allocations, formula inputs (`120+45.50`), month-to-month rollover, moving items between sub-categories, Goal & Bill Planner (anchored to start of month → start of goal month), and 3-column chronological net spend history (expenses + income, excluding transfer-only items) with per-month % mini bars. Optional **Sub-budget Items** sit indented beneath their parent Budget Item for transaction tagging, date-only Goal & Bill countdowns, and 3-month net spent tracking (with parent Budget Items showing both combined Total spend and Direct-only spend when both exist, per-budget collapse/expand toggle, and compact summary pills in `Minimal` or collapsed view). Also includes Manual / A–Z / Amount sorting for both budgets and accounts, collapsible Breakdown Chart & single-line Account Totals (with optional per-account colors and short-form pill toggle), and a 4-level Detail toggle (`Minimal · Standard · Desc · Details`).
- **Raw Data**: Read-only inspector for all 8 relational tables (`accounts`, `categories`, `subcategories`, `budgets`, `subbudgets`, `months`, `transactions`, `settings`) with `Single line | Wrap` toggle, wider text columns, and a clean 10-row cap with a `Show all` toggle per section.
- **Portable & Private**: Full JSON backup/restore (with schema sanitizers and backward-compatible sub-budget support) plus 3 clean, Excel-ready UTF-8 BOM CSVs (preserving emojis):
  - **Transactions CSV** (`Date, Signed Amount, Description, Vendor, Bank Account, Covered By Account, Covered Date, Budget Item, Sub-budget Item, Transfer Only, Highlighted, Notes`, with multiset duplicate detection & preview),
  - **Budgets CSV** (month-independent definitions including optional Level-4 `Sub-budget Item` rows, without calculated or monthly columns), and
  - **Month Balances CSV** (`Month, Budget Item, End of Last Month, Start of This Month (if End of Last Month empty)` — updating only per-month `prevBalancesCents`).
  Also includes per-account ordering (Manual / A–Z / Amount), short forms & colors in Settings → Accounts, and global Spacing & Density (`Compact · Normal`, default `Normal`).

## File Architecture

| File | Responsibility |
|---|---|
| `index.html` | Semantic page layout, CSP meta tag, 4 tabs (`Welcome`, `Budgets`, `Transactions`, `Raw Data`), and 4 native `<dialog>` modals |
| `styles.css` | Light-mode design tokens (`:root`), flat crisp chrome, global `body.density-*` spacing, `content-visibility: auto`, and responsive mobile layout |
| `js/utils.js` | Shared `window.CPL` namespace, constants, exact integer-cents math, formula parser, date helpers, and XSS-safe DOM helpers |
| `js/db.js` | Relational **IndexedDB v2** (`clear_path_ledger_v2`) with 8 flat tables, `localStorage` fallback, `O(1)` `Map` indexes, sanitizers, and atomic writes |
| `js/budget.js` | Memoized 4-level two-pass budget engine (`bucketsById` & `subBudgetsById` `Map`s), goal planner, direct/total 3-month spend history, rollover, SVG Donut + Bar chart, and targeted list/chart rendering |
| `js/csv.js` | RFC 4180 CSV parser & formula-safe exporter (Transactions, Budgets & Month Balances CSVs) plus Schema v2 JSON backup import/export |
| `js/app.js` | Memoized search/filtering, active filter chips, weekday-grouped pagination, multi-select bulk edit, Raw Data section rendering, and unified event delegation |
| `sw.js` | Service Worker (`ledger-v57`) for full offline PWA support |
| `manifest.json` & `icon.svg` | PWA metadata and Clear Path Ledger icon |
| `tests/run.js` | Zero-dependency Node verification suite (syntax, DOM-ID integrity, CSS audit, and unit tests) |
| `scripts/bundle.js` | Zero-dependency bundler that generates a single-file standalone HTML preview |

## Relational Database Schema (`clear_path_ledger_v2`)

All money values are stored as exact **integer cents** and records link via stable prefixed **IDs** (`acc_`, `cat_`, `sub_`, `bud_`, `sbud_`, `tx_`) so renaming any account, category, sub-category, budget, or sub-budget is a single-record update:

1. `accounts` — `{ id, name, shortName, color, sortOrder }`
2. `categories` — `{ id, name, description, sortOrder }`
3. `subcategories` — `{ id, categoryId, name, description, sortOrder }`
4. `budgets` — `{ id, subcategoryId, accountId, name, description, allocType, allocPeriod, allocCents, allocPct, defaultPrevCents, goalDate, goalAmountCents, goalMonthlySpendCents, highlighted, sortOrder }`
5. `subbudgets` *(indexed by `budgetId`)* — `{ id, budgetId, name, description, goalDate, highlighted, sortOrder }`
6. `months` — `{ ym, incomeCents, prevBalancesCents }`
7. `transactions` *(indexed by `date`, `accountId`, `budgetId`, `subBudgetId`)* — `{ id, date, type, amountCents, description, vendor, accountId, coveredByAccountId, coveredDate, categoryId, subcategoryId, budgetId, subBudgetId, notes, highlighted, transferOnly, createdAt, updatedAt }`
8. `settings` — `{ key, value }`

## Development & Verification

No build step or `npm install` is needed. With Node.js (v18+):

```bash
# Run syntax, DOM-ID, CSS, and unit tests
node tests/run.js

# Build a single-file standalone HTML bundle (optional)
node scripts/bundle.js ./dist/ledger-app.html
```
