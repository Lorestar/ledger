# Clear Path Ledger — Workspace Rules

Permanent project guardrails for all sessions in this repository.

## 1. Tech Stack & Runtime Constraints
- **100% vanilla HTML, CSS, and classic `<script defer>` JavaScript** — zero external libraries, zero npm runtime dependencies, zero build tools/bundlers required to run the app.
- **Offline-first & portable:** Must work identically on Android mobile, desktop browsers, GitHub Pages, local NAS, and directly over `file://` (no ES module imports, no required backend, no CDN assets).
- **Light-mode only** with clean, accessible, high-performance UI. Never use `backdrop-filter` or `transition: all` in `styles.css`; keep `@media (max-width: 600px)` at the bottom of `styles.css`.

## 2. Financial Math & Domain Invariants
- **Integer cents everywhere:** Store and compute all monetary values as integer cents (`*Cents` fields). Never accumulate floating-point dollars.
- **Weekly-to-monthly formula:** Based on `365.25` days/year (`Math.round((cents * 365.25) / 84)`).
- **Goal date calculations:** Always compare start of viewed month (`YYYY-MM-01`) to start of goal month (`YYYY-MM-01`).
- **Budget net spent:** Expenses minus income (net), always excluding `transferOnly: true` transactions.
- **Uniqueness:** Budget Item names are globally unique (case-insensitive); Sub-budget names are unique within their parent Budget Item.

## 3. Code & Formatting Conventions
- Attach modules to the `window.CPL` namespace inside strict-mode IIFEs (`js/utils.js` → `js/db.js` → `js/budget.js` → `js/csv.js` → `js/app.js`).
- Escape all user-controlled text with `CPL.utils.escapeHtml` before inserting into HTML strings.
- Use `.tabular` (`font-variant-numeric: tabular-nums`) on financial figures and dates.
- CSV exports must include a UTF-8 BOM (`\uFEFF`) so emojis render cleanly in Excel.
- Preserve existing comments/docstrings unrelated to your change.
- On every user-facing/runtime release (not doc/comment-only edits), bump `APP_VERSION` (`js/utils.js`), `#aboutVersion` (`index.html`), and `CACHE_NAME` (`sw.js`). Do not duplicate version or cache strings in `README.md` or `ARCHITECTURE.md`.

## 4. Privacy & Data Safety
- **Never read, open, parse, print, or commit real user bank exports or personal financial CSV/JSON files** (e.g., files in uploads, Downloads, or outside `tests/`).
- Use only synthetic test fixtures created inside `tests/run.js`.

## 5. Verification, Handoff & Git Workflow
- Always run `node tests/run.js` and ensure all checks (syntax, DOM-ID integrity, CSS audit, functional tests) pass before committing.
- Push changes to the `setup-ledger` branch via `git push origin HEAD:setup-ledger` (do not push directly to `main`).
- Before ending a feature/update session, update `ARCHITECTURE.md` (evergreen AI reference under ~100 lines, no volatile version/test counts) if schema, file structure, or state changed; update `README.md` (plain-English beginner user guide) only when user-facing workflows change.
