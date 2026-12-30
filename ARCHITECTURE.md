# Clear Path Ledger — Architecture

Zero-dependency, offline-first personal budgeting & transaction ledger (vanilla HTML/CSS/JS, IndexedDB with `localStorage` fallback). App version and SW cache name live in `js/utils.js`, `index.html`, and `sw.js`.

## File Map
- `index.html` — Single-page shell (3 views: Welcome, Budgets, Transactions) and 4 native `<dialog>` modals (Transaction, Bulk Edit, Budget/Sub-budget, Settings — which contains Accounts, Vendors, Display, Backup/Import/Export & Reset).
- `styles.css` — Light-mode theme, density modes (`normal` / `compact`), responsive mobile overrides (`<= 600px` at bottom).
- `js/utils.js` — `CPL.config`, `CPL.utils`: `APP_VERSION`, `DEFAULT_SETTINGS`, integer-cent math, `=formula` parser, date/currency formatters, `escapeHtml`, `debounce`, color tinting, modal scroll lock.
- `js/db.js` — `CPL.state`, `CPL.idx`, `CPL.db`: IndexedDB (`clear_path_ledger_v2`) + `localStorage` fallback, sanitizers, `rebuildIndexes()`, O(1) lookup Maps, account/vendor color fast paths.
- `js/budget.js` — `CPL.budget`: Memoized `computeBudgetSnapshot(ym)`, 4-level budget renderer, SVG category/account chart, 3-month spend history, goal planner, budget CRUD modal.
- `js/csv.js` — `CPL.csv`: UTF-8 BOM CSV & JSON export/import for Transactions, Budgets (month-independent), Month Balances, and full JSON backups (merge/replace with ID remapping & duplicate preview).
- `js/app.js` — `CPL.app`: View routing, independent per-tab scroll, Transactions list/filters/bulk edit, shared searchable combobox engine (Transaction, Filter, Bulk Edit), Settings & Vendor styling.
- `sw.js` / `manifest.json` / `icon.svg` — PWA offline cache (Network-First for HTML/CSS/JS, Cache-First for static assets).
- `tests/run.js` — Node `vm`-sandboxed test runner (syntax, DOM-ID integrity, CSS custom-property/perf audit, and functional suites).
- `scripts/bundle.js` — Builds single-file standalone preview HTML (`node scripts/bundle.js <out.html>`).

## Data Schema (8 Flat IndexedDB Stores)
All relationships use stable string IDs so renames/moves preserve history. Money is stored in integer cents.

```
accounts       { id, name, shortName, color, sortOrder }
categories     { id, name, description, sortOrder }
subcategories  { id, categoryId -> categories.id, name, description, sortOrder }
budgets        { id, subcategoryId -> subcategories.id, name (globally unique),
                 accountId -> accounts.id, allocType ('fixed'|'pct_income'|'pct_remainder'),
                 allocPeriod ('week'|'month'|'year'), allocCents, allocPct, defaultPrevCents,
                 goalDate, goalAmountCents, goalMonthlySpendCents, highlighted, description, sortOrder }
subbudgets     { id, budgetId -> budgets.id, name (unique per budgetId),
                 description, goalDate, highlighted, sortOrder }
months         { ym ('YYYY-MM'), incomeCents (nullable; falls back to settings.defaultIncomeCents),
                 prevBalancesCents: { [budgetId]: cents } }
transactions   { id, date ('YYYY-MM-DD'), type ('expense'|'income'), amountCents, description,
                 vendor, accountId, coveredByAccountId, coveredDate, categoryId, subcategoryId,
                 budgetId, subBudgetId, notes, highlighted, transferOnly, createdAt, updatedAt }
settings       Key-value store (density, budgetViewMode, budgetSort, accountSort, currency,
                 showNotes, txShowFullCategory, useShortAccountNames, searchAmounts,
                 budgetsCustomized, vendorStyles: { [vendorKey]: { name, border, bg, text } }, ...)
```

## State & Indexing (`CPL.state` / `CPL.idx`)
- `CPL.state` holds in-memory arrays for all stores plus UI state (`activeView`, `viewScrollY`, `filters`, `selectedIds`, `budgetMonth`, `budgetCollapsedCatIds`, `budgetCollapsedSubBudgetIds`, `dataVersion`).
- `CPL.db.rebuildIndexes()` populates O(1) Maps (`accountsById`, `categoriesById`, `subcategoriesById`, `budgetsById`, `budgetsByNameLower`, `subBudgetsById`, `subBudgetsByBudgetId`, `txById`, etc.) plus pre-lowercased name Maps (`accountNamesLower`, `budgetNamesLower`, etc.) used by fast search, and increments `state.dataVersion` to invalidate caches (`computeBudgetSnapshot`, combobox entries, description suggestions).

## Non-Obvious Design Decisions
- **Smart startup view:** Opens `welcome` on fresh defaults, `budgets` once budgets are customized (`budgetsCustomized: true`), and `transactions` once any transaction exists.
- **Level-4 Sub-budgets:** Used only for optional transaction tagging, net spend tracking (parent shows Direct + Total), and date-only goals—never for bank account, allocation, or live balance (all live at the Budget Item level).
- **CSV separation:** Budgets CSV is month-independent (no calculated/monthly columns); Month Balances CSV handles month-specific `End of Last Month` / `Start of This Month`; Transactions CSV uses `Signed Amount` + unique `Budget Item` + optional `Sub-budget Item`.
- **Hierarchical filter narrowing:** `getFilteredTransactions()` in `js/app.js` narrows a selected parent branch when a child Sub-category, Budget Item, or Sub-budget is also selected, while keeping unrelated selected branches additive.
- **Scroll stability:** Independent scroll per tab (`viewScrollY`), modal background scroll lock, and intrinsic height lock + rAF restore on Edit Transaction save to prevent jump.
- **Shared combobox & filter helpers:** Transaction, Filter, and Bulk Edit budget comboboxes share ranking, option rendering, and keyboard navigation in `js/app.js`.
