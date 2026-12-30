# Clear Path Ledger

A private, offline-first personal budget and transaction tracker in a clean light-mode design. No accounts, no servers, and nothing to install — it works on Android, desktop browsers, GitHub Pages, a local NAS, or directly from a folder on your computer.

## Getting Started

- **Open it:** Visit your hosted link (such as GitHub Pages or a local NAS), or double-click `index.html` in a local folder.
- **Use it on Android:** Open the hosted link in Chrome, tap **⋮ → Add to Home screen**, and it runs like a full-screen offline app.
- **First launch:** Clear Path Ledger opens on **Welcome** when fresh, jumps to **Budgets** once you customize your budget, and opens straight to **Transactions** once you add your first entry.

## How Budgeting Works

Budgets are organized into up to 4 levels:

`Category → Sub-category → Budget Item → Sub-budget Item`

For example: `Transport → Vehicle → Car Costs → Rego / Insurance`.

- **Budget Items** are the core envelopes (names must be unique across the whole app). Each one connects to a **Bank Account** and uses one of three monthly allocation modes:
  - **Fixed amount** (per week, month, or year — weekly and yearly amounts automatically convert to a monthly figure),
  - **% of monthly income**, or
  - **% of remainder** (a share of whatever is left after fixed and `% of income` items).
- **Quick math:** Income, allocation, balance, and goal fields accept formulas like `120+45.50` or `(1200+300)/12`.
- **Goals & Bill Planner:** Add a due date, a target amount, or both (plus optional expected monthly spend) to see how far ahead or behind you are and the ideal monthly amount to stay on track.
- **3-month spend history:** Shows net spend (expenses minus refunds, excluding transfer-only entries) over the last three months with mini progress bars.
- **Sub-budget Items (optional):** Nested under a Budget Item to tag individual items, track their own spend, and set date-only due dates. They never split the parent's bank account, monthly allocation, or live balance.
- **Month tools:** Use **Roll over** to carry last month's ending live balances into the new month, expand **Budget Breakdown** (chart) or **Account Totals**, sort budgets or accounts (**Manual**, **A–Z**, or **Amount ↓**), and switch detail levels (**Minimal · Standard · Desc · Details**).

## Tracking Transactions

- **Add an entry:** Tap **Add Transaction** (or the **+** button on mobile). Search for a **Budget Item** or **Sub-budget Item** and Clear Path Ledger automatically fills the Category, Sub-category, and shows the linked bank account.
- **Description suggestions:** Typing a description suggests past entries, prioritizing ones previously used on the same sub-budget or budget item.
- **Search & filters:** Filter by Bank Account (with **Include covered by**), Category, Sub-category, Budget/Sub-budget, Type, Highlight status, or Date range. Dismiss active filters using the chips below the search bar.
- **Helpful tags:**
  - **Covered by:** Record when one account paid for something covered by another account (shows as `DD/MM X > Y`).
  - **⚑ Highlight:** Flag an item or budget for follow-up.
  - **⇄ Transfer only:** Exclude internal transfers from monthly spend stats.
- **Bulk edit:** Tap **Select** to update or delete multiple transactions at once.
- **Desktop shortcuts:** Press `/` to search, or `n` to add a transaction.

## Settings & Customization

Open **Settings** in the top-right corner to adjust:

- **Accounts:** Add, rename, reorder, set optional short names for compact pills, and pick subtle account tint colors.
- **Vendors:** Customize the border, background, and letter colors for each vendor's circle icon.
- **Display:** Switch row spacing (**Normal** or **Compact**), toggle the **Full path** category label, show notes inline, include amounts in search, and choose your currency symbol.

## Backups & Spreadsheets

Under **Settings → Backup & Data**, you can export or import:

- **JSON Backup (recommended for backups):** Saves everything in one file (accounts, budgets, sub-budgets, months, transactions, and settings). Import to **Merge** with existing data or **Replace** everything on another device.
- **Budgets CSV:** Month-independent budget definitions, including optional Sub-budget Item rows.
- **Month Balances CSV:** Per-month carryover balances (`End of Last Month` or `Start of This Month`) for the selected budget month.
- **Transactions CSV:** Everyday entries using a signed amount (`+` income, `-` expense) and unique Budget Item name, with likely-duplicate detection on import.

> **Tip:** When restoring from CSVs into a fresh app, import **Budgets CSV first**, then **Month Balances CSV**, then **Transactions CSV**. Exported CSVs include a UTF-8 BOM so emojis display properly in Excel — keep **CSV UTF-8** when saving.

## Privacy & Offline Use

Everything you enter stays on your device inside your browser's local storage (IndexedDB, with a `localStorage` fallback). Nothing is sent to any server. Because browser data can be lost if you clear site data or switch devices, save a **JSON Backup** periodically.

## For Developers

Clear Path Ledger is built with vanilla HTML, CSS, and classic `<script defer>` JavaScript with zero runtime dependencies. See [ARCHITECTURE.md](ARCHITECTURE.md) for the file map and schema, and [GEMINI.md](GEMINI.md) for project conventions.

```bash
node tests/run.js                          # Verify syntax, DOM IDs, CSS, and tests
node scripts/bundle.js ./dist/ledger-app.html  # Build a single-file HTML bundle
```
