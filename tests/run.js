#!/usr/bin/env node
/*
  Zero-dependency verification suite for Clear Path Ledger.
  Usage: node tests/run.js
*/
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const jsFiles = ['js/utils.js', 'js/db.js', 'js/budget.js', 'js/csv.js', 'js/app.js', 'sw.js'];

function makeClassList() {
  const set = new Set();
  return {
    add(...cls) { cls.forEach((c) => set.add(c)); },
    remove(...cls) { cls.forEach((c) => set.delete(c)); },
    toggle(c, force) {
      if (force === undefined) set.has(c) ? set.delete(c) : set.add(c);
      else if (force) set.add(c);
      else set.delete(c);
    },
    contains(c) { return set.has(c); }
  };
}

function createSandbox(opts = {}) {
  const elements = {};
  const docListeners = {};

  function makeEl(id) {
    if (!elements[id]) {
      elements[id] = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        checked: false,
        hidden: false,
        disabled: false,
        open: false,
        type: 'month',
        options: [],
        dataset: {},
        style: {},
        className: '',
        attrs: {},
        listeners: {},
        children: [],
        classList: makeClassList(),
        appendChild(child) { this.children.push(child); return child; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        removeAttribute(k) { delete this.attrs[k]; },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        contains() { return false; },
        focus() { this._focused = true; },
        click() { this._clicked = true; },
        showModal() { this.open = true; },
        close() {
          const wasOpen = this.open;
          this.open = false;
          if (wasOpen && this.listeners.close) {
            for (const fn of this.listeners.close) fn({});
          }
        },
        querySelector() { return null; },
        querySelectorAll() { return []; }
      };
    }
    return elements[id];
  }

  const docEl = makeEl('__documentElement');
  const bodyEl = makeEl('__body');
  const mainWrap = makeEl('__mainWrap');

  const sandbox = {
    window: {},
    document: {
      documentElement: docEl,
      body: bodyEl,
      getElementById: (id) => makeEl(id),
      createElement: (tag) => ({ tagName: tag.toUpperCase(), children: [], appendChild(c) { this.children.push(c); return c; } }),
      querySelector: (sel) => (sel === '.main-wrap' ? mainWrap : null),
      querySelectorAll: () => [],
      activeElement: null,
      addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); }
    },
    navigator: {},
    localStorage: {
      _map: {},
      getItem(k) { return this._map[k] ?? null; },
      setItem(k, v) { this._map[k] = String(v); }
    },
    location: { protocol: 'file:' },
    scrollY: 0,
    scrollTo(_x, y) { this.scrollY = Number(y) || 0; },
    requestAnimationFrame(fn) {
      const id = setTimeout(fn, 0);
      return id;
    },
    cancelAnimationFrame(id) { clearTimeout(id); },
    Intl, Date, Math, Number, String, Array, Object, Map, Set, JSON, RegExp, Promise, Error, TypeError,
    setTimeout, clearTimeout, console,
    Blob: function () {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => '' }
  };
  if (opts.indexedDB) sandbox.indexedDB = opts.indexedDB;
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  for (const f of ['js/utils.js', 'js/db.js', 'js/budget.js', 'js/csv.js', 'js/app.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), sandbox, { filename: f });
  }

  return { sandbox, elements, makeEl, docEl, bodyEl, mainWrap, docListeners };
}

async function run() {
  // 1. JS syntax checks
  for (const f of [...jsFiles, 'scripts/bundle.js']) {
    new vm.Script(fs.readFileSync(path.join(root, f), 'utf8'), { filename: f });
  }
  console.log('✓ Syntax checks passed');

  // 2. HTML DOM-ID consistency & CSP check
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const appJsAll = jsFiles
    .filter((f) => f.startsWith('js/'))
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8'))
    .join('\n');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missingIds = [];
  for (const m of appJsAll.matchAll(/\$\(\s*["']([^"']+)["']\s*\)/g)) {
    if (!htmlIds.has(m[1])) missingIds.push(m[1]);
  }
  assert.deepStrictEqual(missingIds, [], `Missing DOM IDs: ${missingIds.join(', ')}`);
  assert.ok(html.includes('Content-Security-Policy'), 'Expected CSP meta tag in index.html');
  console.log('✓ DOM-ID integrity & CSP checks passed');

  // 3. CSS performance, accessibility & cleanup audit
  assert.ok(!/backdrop-filter\s*:/i.test(css), 'Unexpected backdrop-filter in styles.css');
  assert.ok(!/transition\s*:\s*all\b/i.test(css), 'Unexpected transition: all in styles.css');
  assert.ok(css.includes('prefers-reduced-motion'), 'Missing prefers-reduced-motion rule');
  assert.ok(css.includes('content-visibility: auto'), 'Missing content-visibility: auto rule');
  const mediaIdx = css.indexOf('@media (max-width: 600px)');
  const fallbackIdx = css.indexOf('.budget-month-fallback');
  assert.ok(mediaIdx > fallbackIdx, '@media (max-width: 600px) should appear at the bottom of styles.css');
  assert.ok(!css.includes('density-comfortable'), 'Removed comfortable density should not exist in styles.css');
  assert.ok(!css.includes('raw-limit-control'), 'Removed raw-limit-control should not exist in styles.css');
  assert.ok(!css.includes('#viewData'), 'Removed Raw Data tab rules should not exist in styles.css');
  assert.ok(!html.includes('data-density="comfortable"'), 'Removed comfortable density button should not exist in index.html');
  assert.ok(!html.includes('raw-limit-control'), 'Removed raw-limit-control should not exist in index.html');
  assert.ok(!html.includes('id="viewData"') && !html.includes('data-view="data"'), 'Removed Raw Data tab should not exist in index.html');
  assert.ok(
    /\.tx-row\.is-highlighted,\s*\.budget-row\.is-highlighted\s*\{[^}]*box-shadow:\s*inset/.test(css),
    'Highlighted rows should use inset box-shadow so vendor circle and text stay aligned'
  );
  // Every CSS var(--...) reference must correspond to a defined custom property in styles.css
  const definedCssVars = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const undefinedCssVars = [...new Set([...css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]))]
    .filter((v) => !definedCssVars.has(v));
  assert.deepStrictEqual(undefinedCssVars, [], `Undefined CSS custom properties: ${undefinedCssVars.join(', ')}`);
  assert.ok(
    css.indexOf('.subbudget-row.is-highlighted') > css.indexOf('.subbudget-row.goal-urgent'),
    '.subbudget-row.is-highlighted must appear after .subbudget-row.goal-* so highlight tint wins in cascade'
  );
  for (const id of ['searchInput', 'newAccountInput', 'newVendorInput', 'vendorSearchInput', 'customCurrencyInput']) {
    const tagMatch = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
    assert.ok(tagMatch && /aria-label="/.test(tagMatch[0]), `Expected aria-label on #${id}`);
  }
  console.log('✓ CSS performance, accessibility, custom-property & cleanup audit passed');

  // 4. Functional unit tests
  const { sandbox, elements, makeEl, docEl, bodyEl, mainWrap, docListeners } = createSandbox();
  await new Promise((r) => setTimeout(r, 20));
  const CPL = sandbox.CPL;

  // 4a. Utils: math, formulas, weekly 365.25-day rate, weekday date formatting, strict dates, debounce.cancel
  assert.strictEqual(CPL.config.DEFAULT_SETTINGS.density, 'normal');
  assert.ok(bodyEl.classList.contains('density-normal'), 'Default body density should be normal');
  assert.strictEqual(CPL.utils.toCents(19.99), 1999);
  assert.strictEqual(CPL.utils.formulaToCents('=120 + 45.50'), 16550);
  assert.strictEqual(CPL.utils.formulaToCents('(1200 + 300) / 12'), 12500);
  assert.strictEqual(CPL.utils.fixedToMonthlyCents(10000, 'week'), Math.round((10000 * 365.25) / 84));
  assert.strictEqual(CPL.utils.fixedToMonthlyCents(120000, 'year'), 10000);
  assert.ok(/Thursday/i.test(CPL.utils.formatDateWithWeekday('2026-12-24')));
  assert.strictEqual(CPL.csv.parseFlexibleDate('2026-02-30'), null);
  assert.strictEqual(CPL.csv.parseFlexibleDate('2024-02-29'), '2024-02-29');

  let debouncedFired = 0;
  const debouncedFn = CPL.utils.debounce(() => { debouncedFired += 1; }, 15);
  debouncedFn();
  debouncedFn.cancel();
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(debouncedFired, 0, 'debounce.cancel() must prevent queued invocation');
  console.log('✓ Core math, formulas, strict dates & debounce.cancel passed');

  // 4b. Budgets: snapshot O(1) bucketsById, 3-month spend excluding transferOnly, partially categorized warning, goal math & view modes
  const acc = CPL.state.accounts[0];
  const cat = CPL.state.categories[0];
  const sub = CPL.state.subcategories.find((s) => s.categoryId === cat.id);
  const bud = CPL.state.budgets.find((b) => b.subcategoryId === sub.id);
  cat.name = 'Home & Property Maintenance';
  sub.name = 'Outdoor & Garden Services';
  bud.name = 'Lawn Mowing & Landscaping Equipment';
  bud.allocCents = 10000;
  bud.goalDate = '2027-03-15';
  bud.goalAmountCents = 40000;

  CPL.state.budgetMonth = '2026-12';
  CPL.state.transactions = [
    { id: 'tx_1', date: '2026-12-24', type: 'expense', amountCents: 12000, description: 'Mower service', vendor: 'Garden Pro', accountId: acc.id, categoryId: cat.id, subcategoryId: sub.id, budgetId: bud.id, notes: '', highlighted: true, transferOnly: false, createdAt: 3 },
    { id: 'tx_2', date: '2026-12-24', type: 'expense', amountCents: 5000, description: 'Internal transfer', vendor: '', accountId: acc.id, categoryId: cat.id, subcategoryId: sub.id, budgetId: bud.id, notes: '', highlighted: false, transferOnly: true, createdAt: 2 },
    { id: 'tx_3', date: '2026-11-10', type: 'expense', amountCents: 4000, description: 'Blades', vendor: '', accountId: acc.id, categoryId: cat.id, subcategoryId: sub.id, budgetId: bud.id, notes: '', highlighted: false, transferOnly: false, createdAt: 1 },
    { id: 'tx_partial', date: '2026-12-20', type: 'expense', amountCents: 2500, description: 'Misc hardware', vendor: '', accountId: acc.id, categoryId: cat.id, subcategoryId: '', budgetId: '', notes: '', highlighted: false, transferOnly: false, createdAt: 4 }
  ];
  CPL.db.rebuildIndexes();

  const snap = CPL.budget.computeBudgetSnapshot('2026-12');
  assert.ok(snap.bucketsById instanceof sandbox.Map, 'Expected bucketsById Map on snapshot');
  const bSnap = snap.bucketsById.get(bud.id);
  assert.ok(bSnap, 'Expected O(1) lookup of budget bucket');
  // Spend history is oldest -> latest (Oct -> Nov -> Dec); Dec excludes tx_2 (transferOnly) so 12000 (120% > 100% => overBudget)
  assert.strictEqual(bSnap.spendHistory[0].ym, '2026-10');
  assert.strictEqual(bSnap.spendHistory[0].spentCents, 0);
  assert.strictEqual(bSnap.spendHistory[0].overBudget, false);
  assert.strictEqual(bSnap.spendHistory[1].ym, '2026-11');
  assert.strictEqual(bSnap.spendHistory[1].spentCents, 4000);
  assert.strictEqual(bSnap.spendHistory[1].overBudget, false);
  assert.strictEqual(bSnap.spendHistory[2].ym, '2026-12');
  assert.strictEqual(bSnap.spendHistory[2].spentCents, 12000);
  assert.strictEqual(bSnap.spendHistory[2].overBudget, true);
  // Partially categorized expense (Category set, no Budget Item) must surface in uncategorized warning
  assert.strictEqual(snap.uncategorizedTxCount, 1);
  assert.strictEqual(snap.uncategorizedActivityCents, -2500);
  // Goal months from 2026-12-01 to 2027-03-01 is 3 months
  assert.strictEqual(bSnap.goal.goalMonthStart, '2027-03-01');
  assert.strictEqual(bSnap.goal.monthDiff, 3);
  assert.strictEqual(CPL.budget.getBudgetViewMode({ budgetViewMode: 'compact' }), 'minimal');
  // Remove tx_partial before UI date-header count checks
  CPL.state.transactions = CPL.state.transactions.filter((t) => t.id !== 'tx_partial');
  CPL.db.rebuildIndexes();
  console.log('✓ Budget engine, O(1) bucketsById, partial-cat warning, spend history & goals passed');

  // 4c. Transactions UI: weekday headers, budget-only vs full-path toggle, vendor circle icons, filter chips & keyboard shortcuts
  CPL.state.filters.accountIds = [acc.id];
  CPL.app.switchView('transactions');
  const txHtml = elements.txListContainer.innerHTML;
  assert.strictEqual((txHtml.match(/class="tx-date-header"/g) || []).length, 2);
  assert.ok(/Thursday/i.test(txHtml));
  // Default is budget-item-only (txShowFullCategory: false)
  assert.strictEqual(CPL.state.settings.txShowFullCategory, false);
  assert.ok(txHtml.includes('Lawn Mowing &amp; Landscaping Equipment'));
  assert.ok(!txHtml.includes('class="tx-cat-parent"'), 'Budget-item-only mode should omit parent category breadcrumb');
  // Vendor circle icon: capital first letter with black border & letter on white bg; blank when no vendor
  assert.ok(txHtml.includes('class="tx-avatar" aria-hidden="true" style="border-color:#000000;background-color:#ffffff;color:#000000">G</span>'));
  assert.ok(txHtml.includes('class="tx-avatar" aria-hidden="true" style="border-color:#000000;background-color:#ffffff;color:#000000"></span>'));

  // Toggle full category path ON -> displays full Category › Sub-category › Budget Item breadcrumb
  CPL.state.settings.txShowFullCategory = true;
  CPL.app.renderAll();
  const txHtmlFull = elements.txListContainer.innerHTML;
  assert.ok(txHtmlFull.includes('class="tx-cat-parent"'), 'Full path mode should display parent categories');
  assert.ok(txHtmlFull.includes('Home &amp; Property Maintenance'));
  assert.ok(txHtmlFull.includes('Outdoor &amp; Garden Services'));
  CPL.state.settings.txShowFullCategory = false;

  // Custom vendor colors + hex normalization/sanitization + Vendors Settings tab rendering
  assert.strictEqual(CPL.utils.normalizeHexInput('#15803D'), '#15803d');
  assert.strictEqual(CPL.utils.normalizeHexInput('15803d'), '#15803d');
  assert.strictEqual(CPL.utils.normalizeHexInput('#09f'), '#0099ff');
  assert.strictEqual(CPL.utils.normalizeHexInput('f0a'), '#ff00aa');
  assert.strictEqual(CPL.utils.normalizeHexInput('#09f', { allowShort: false }), null);
  assert.strictEqual(CPL.utils.normalizeHexInput('not-a-color'), null);

  CPL.state.settings.vendorStyles = CPL.db.sanitizeVendorStyles({
    'garden pro': { name: 'Garden Pro', border: '#15803d', bg: '#f0fdf4', text: 'javascript:alert(1)' }
  });
  const gpStyle = CPL.db.getVendorStyle('  GARDEN PRO  ');
  assert.strictEqual(gpStyle.border, '#15803d');
  assert.strictEqual(gpStyle.bg, '#f0fdf4');
  assert.strictEqual(gpStyle.text, '#000000', 'Invalid color must fall back safely to default black');
  CPL.app.renderAll();
  assert.ok(elements.txListContainer.innerHTML.includes('style="border-color:#15803d;background-color:#f0fdf4;color:#000000">G</span>'));
  CPL.app.renderManageVendors();
  assert.ok(elements.vendorsList.innerHTML.includes('Garden Pro'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-color-field="border" value="#15803d"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-hex-field="border" value="#15803d"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-hex-field="bg" value="#f0fdf4"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-hex-field="text" value="#000000"'));
  assert.ok(elements.vendorsList.innerHTML.includes('data-vendor-action="reset"'));

  assert.strictEqual(elements.activeFilterChips.hidden, false);
  assert.ok(elements.activeFilterChips.innerHTML.includes(`Account: ${acc.name}`));
  CPL.state.filters.accountIds = [];

  // Unified global keydown listener (Escape closes overflow menu, '/' focuses search, 'n' opens modal)
  assert.strictEqual(docListeners.keydown.length, 1, 'Expected a single unified global keydown listener');
  const kd = docListeners.keydown[0];
  const menu = makeEl('budgetMoreMenu');
  menu.open = true;
  kd({ key: 'Escape', target: { tagName: 'BODY' }, preventDefault() {} });
  assert.strictEqual(menu.open, false);
  elements.searchInput._focused = false;
  kd({ key: '/', target: { tagName: 'BODY' }, preventDefault() {} });
  assert.strictEqual(elements.searchInput._focused, true);
  console.log('✓ Transactions UI, category toggle, vendor icons, filter chips & keyboard handler passed');

  // 4d. Budgets UI: minimal header icon buttons, atomic saveSettings & sanitizeSettings
  CPL.budget.renderBudgetList();
  const budHtml = elements.budgetListContainer.innerHTML;
  assert.ok(budHtml.includes('btn-icon') && budHtml.includes('>✎</button>') && budHtml.includes('>+</button>'));
  const okSettings = await CPL.db.saveSettings({ budgetViewMode: 'details', showNotes: true });
  assert.strictEqual(okSettings, true);
  const cleanedSettings = CPL.db.sanitizeSettings({
    initialized: true,
    density: 'comfortable',
    budgetCompact: true,
    budgetShowDescriptions: true,
    budgetShowDetails: true,
    budgetsCustomized: 1
  });
  assert.strictEqual(cleanedSettings.density, 'normal', 'Legacy comfortable density must coerce to normal');
  assert.strictEqual(cleanedSettings.budgetsCustomized, true);
  assert.strictEqual('initialized' in cleanedSettings, false);
  assert.strictEqual('budgetCompact' in cleanedSettings, false);
  assert.strictEqual('budgetShowDescriptions' in cleanedSettings, false);
  assert.strictEqual('budgetShowDetails' in cleanedSettings, false);
  assert.strictEqual(CPL.db.sanitizeSettings({ density: 'compact' }).density, 'compact');
  console.log('✓ Budgets UI, atomic saveSettings & sanitizeSettings passed');

  // 4e. Removed Raw Data view safely falls back & vendorStyles persists cleanly in JSON backup
  CPL.app.switchView('data');
  assert.strictEqual(CPL.state.activeView, 'transactions', 'Switching to removed data view should fall back to transactions');
  assert.strictEqual('rawWrap' in CPL.state.settings, false, 'Removed rawWrap setting must not exist');
  assert.strictEqual('rawExpanded' in CPL.state, false, 'Removed rawExpanded state must not exist');
  const backupJson = JSON.stringify({ settings: CPL.state.settings });
  assert.ok(backupJson.includes('Garden Pro'), 'vendorStyles should serialize cleanly in JSON');
  console.log('✓ Raw Data removal fallback & JSON serialization passed');

  // 4f. Partial Budgets CSV merge preserves omitted fields & replace scrubs orphaned prevBalancesCents
  const partialCsv = 'Category,Sub-category,Budget Item,Allocation Value\nHome & Property Maintenance,Outdoor & Garden Services,Lawn Mowing & Landscaping Equipment,200';
  const parsedBud = CPL.csv.parseBudgetsCSV(partialCsv);
  assert.strictEqual(parsedBud.presentCols.goalDate, false);
  assert.strictEqual(parsedBud.presentCols.allocValue, true);
  CPL.csv.applyBudgetCsvImport(parsedBud, 'merge');
  const updatedBud = CPL.idx.budgetsById.get(bud.id);
  assert.strictEqual(updatedBud.allocCents, 20000);
  assert.strictEqual(updatedBud.goalDate, '2027-03-15', 'Omitted goalDate column must be preserved on merge');

  // Budgets CSV replace must scrub orphaned budgetId keys from state.months[].prevBalancesCents
  CPL.state.months.push({ ym: '2026-12', incomeCents: 500000, prevBalancesCents: { [bud.id]: 1000, bud_stale_orphan: 9999 } });
  const parsedBudReplace = CPL.csv.parseBudgetsCSV(partialCsv);
  CPL.csv.applyBudgetCsvImport(parsedBudReplace, 'replace');
  const decMonthAfter = CPL.state.months.find((m) => m.ym === '2026-12');
  assert.strictEqual(decMonthAfter.prevBalancesCents[bud.id], 1000);
  assert.strictEqual('bud_stale_orphan' in decMonthAfter.prevBalancesCents, false, 'Deleted budget IDs must be scrubbed from prevBalancesCents');
  console.log('✓ Partial Budgets CSV merge preservation & replace carryover cleanup passed');

  // 4g. Transactions CSV multiset duplicate detection, ID column parsing, FileReader preview & import modes
  const existingForDup = [
    { id: 'tx_1', date: '2026-12-24', type: 'expense', amountCents: 12000, description: 'Mower service', vendor: 'Garden Pro' },
    { id: 'tx_c1', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee', vendor: 'Corner Coffee' }
  ];
  // Case/whitespace normalization + multiset two-coffees test + ID-match slot consumption
  const dupRes1 = CPL.csv.detectCsvDuplicates([
    { id: 'tx_new1', date: '2026-12-24', type: 'expense', amountCents: 12000, description: '  MOWER   service ', vendor: '' },
    { id: 'tx_new2', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee', vendor: '' },
    { id: 'tx_new3', date: '2026-12-25', type: 'expense', amountCents: 550, description: 'Corner Coffee', vendor: '' },
    { id: 'tx_new4', date: '2026-12-26', type: 'income', amountCents: 100000, description: 'Paycheck', vendor: '' }
  ], existingForDup);
  assert.strictEqual(dupRes1.duplicates.length, 2, 'Should flag mower service + 1st coffee as duplicates');
  assert.strictEqual(dupRes1.unique.length, 2, 'Should keep 2nd coffee + paycheck as unique');

  // Fresh day with 0 existing coffees: 2 identical coffees in CSV must both be unique
  const dupResFresh = CPL.csv.detectCsvDuplicates([
    { id: 'tx_f1', date: '2026-12-27', type: 'expense', amountCents: 550, description: 'Corner Coffee' },
    { id: 'tx_f2', date: '2026-12-27', type: 'expense', amountCents: 550, description: 'Corner Coffee' }
  ], existingForDup);
  assert.strictEqual(dupResFresh.duplicates.length, 0);
  assert.strictEqual(dupResFresh.unique.length, 2);

  // Optional ID column in CSV is parsed and matched by detectCsvDuplicates even if description changed
  const idCsv = 'ID,Date,Description,Signed Amount\ntx_c1,2026-12-25,Renamed Coffee,-5.50\ntx_fresh_id,2026-12-25,Brand New,-7.00';
  const parsedWithIds = CPL.csv.parseTransactionsCSV(idCsv);
  assert.strictEqual(parsedWithIds.transactions[0].id, 'tx_c1');
  assert.strictEqual(parsedWithIds.transactions[1].id, 'tx_fresh_id');
  const dupResId = CPL.csv.detectCsvDuplicates(parsedWithIds.transactions, existingForDup);
  assert.strictEqual(dupResId.duplicates.length, 1);
  assert.strictEqual(dupResId.unique.length, 1);

  // Regression: handleCsvImportSelected renders duplicate preview safely via escapeHtml (no ReferenceError)
  const txCsvWithDup = [
    'Date,Description,Signed Amount,Bank Account',
    '2026-12-24,Mower service,-120.00,OnlyDupAccount',
    '2026-12-26,Fresh Groceries,-45.25,FreshAccount'
  ].join('\n');
  sandbox.FileReader = function MockFileReader() {
    this.readAsText = (file) => {
      this.result = file.text;
      if (this.onload) this.onload();
    };
  };
  makeEl('toast').textContent = '';
  CPL.csv.handleCsvImportSelected({ target: { files: [{ text: txCsvWithDup }], value: 'test.csv' } });
  assert.strictEqual(elements.importDupBox.hidden, false, 'Duplicate preview box must be visible');
  assert.ok(elements.importDupList.innerHTML.includes('Mower service'), 'Duplicate preview list must render without throwing');
  assert.strictEqual(makeEl('toast').textContent, '', 'handleCsvImportSelected must not error toast');
  assert.strictEqual(elements.importMergeBtn.textContent, 'Add 1 new');
  assert.strictEqual(elements.importMergeBtn.disabled, false);

  const countBefore = CPL.state.transactions.length;
  const parsedTxCsv = CPL.state.pendingImport.data;
  const d1 = parsedTxCsv.duplicates;

  // When all rows are duplicates and skip is checked, merge button disables
  CPL.state.pendingImport = { kind: 'csv', data: { transactions: d1, unique: [], duplicates: d1, newAccounts: [] } };
  CPL.csv.syncCsvImportActionUI();
  assert.strictEqual(elements.importMergeBtn.disabled, true);
  assert.strictEqual(elements.importMergeBtn.textContent, 'No new transactions');
  elements.importSkipDuplicatesToggle.checked = false;
  CPL.csv.syncCsvImportActionUI();
  assert.strictEqual(elements.importMergeBtn.disabled, false);
  assert.strictEqual(elements.importMergeBtn.textContent, 'Add all 1');

  // Restore full pending import, enable skip duplicates, and merge
  CPL.state.pendingImport = { kind: 'csv', data: parsedTxCsv };
  elements.importSkipDuplicatesToggle.checked = true;
  await CPL.csv.applyImport('merge');
  assert.strictEqual(CPL.state.transactions.length, countBefore + 1, 'Merge with skip duplicates should add only 1 new tx');
  assert.ok(CPL.state.accounts.some((a) => a.name === 'FreshAccount'), 'Account used by new tx should be created');
  assert.ok(!CPL.state.accounts.some((a) => a.name === 'OnlyDupAccount'), 'Account referenced only by skipped duplicate should not be created');

  // Merging same CSV again with skip unchecked adds both rows
  const parsedTxCsv2 = CPL.csv.parseTransactionsCSV(txCsvWithDup);
  CPL.state.pendingImport = { kind: 'csv', data: parsedTxCsv2 };
  elements.importSkipDuplicatesToggle.checked = false;
  await CPL.csv.applyImport('merge');
  assert.strictEqual(CPL.state.transactions.length, countBefore + 3, 'Merge with skip unchecked should add all CSV rows');

  // Replace swaps all transactions regardless of duplicates
  const parsedTxCsv3 = CPL.csv.parseTransactionsCSV(txCsvWithDup);
  CPL.state.pendingImport = { kind: 'csv', data: parsedTxCsv3 };
  await CPL.csv.applyImport('replace');
  assert.strictEqual(CPL.state.transactions.length, 2, 'Replace mode should swap transactions with CSV rows');

  // Regression: JSON backup replace updates state.accounts BEFORE sanitizing budgets & transactions
  CPL.state.pendingImport = {
    kind: 'json',
    data: {
      schemaVersion: 2,
      accounts: [{ id: 'acc_restored_1', name: 'Restored Checking', sortOrder: 0 }],
      categories: [{ id: 'cat_r1', name: 'Restored Cat', sortOrder: 0 }],
      subcategories: [{ id: 'sub_r1', categoryId: 'cat_r1', name: 'Restored Sub', sortOrder: 0 }],
      budgets: [{ id: 'bud_r1', subcategoryId: 'sub_r1', name: 'Restored Bud', accountId: '', allocCents: 15000 }],
      months: [],
      transactions: [
        { id: 'tx_r1', date: '2026-12-27', type: 'expense', amountCents: 1000, description: 'Omitted Acc' },
        { id: 'tx_r2', date: '2026-12-27', type: 'expense', amountCents: 500, description: 'Unassigned Acc', accountId: '' }
      ],
      settings: { density: 'comfortable', budgetCompact: true }
    }
  };
  await CPL.csv.applyImport('replace');
  assert.strictEqual(CPL.state.accounts[0].id, 'acc_restored_1');
  assert.strictEqual(CPL.state.budgets[0].accountId, 'acc_restored_1', 'Restored budget with blank accountId must resolve to restored account');
  assert.strictEqual(CPL.idx.txById.get('tx_r1').accountId, 'acc_restored_1', 'Restored tx with omitted accountId must resolve to restored default account');
  assert.strictEqual(CPL.idx.txById.get('tx_r2').accountId, '', 'Restored tx with explicit empty accountId must remain unassigned');
  assert.strictEqual(CPL.state.settings.density, 'normal', 'JSON restore must sanitize density');
  assert.strictEqual(CPL.state.settings.budgetsCustomized, true, 'Pre-v2.13 JSON restore with allocCents > 0 must infer budgetsCustomized');
  console.log('✓ Transactions CSV duplicate preview, ID parsing & JSON replace ordering passed');

  // 4h. Covered-by transfer fields (DD/MM X > Y), CSV parsing & category tagged-account badge (single + multi-account mismatch)
  CPL.db.seedDefaults();
  assert.strictEqual(CPL.utils.formatDayMonth('2026-12-27'), '27/12');
  assert.strictEqual(CPL.utils.formatDayMonth(''), '');
  const expensesAcc = CPL.state.accounts[0]; // Checking
  const savingsAcc = CPL.state.accounts[1];  // Savings
  const cardAcc = CPL.state.accounts[2];     // Credit Card
  const hCat = CPL.state.categories[0];
  const hSub = CPL.state.subcategories.find((s) => s.categoryId === hCat.id);
  const hBuds = CPL.state.budgets.filter((b) => b.subcategoryId === hSub.id);
  const hBud = hBuds[0];
  hBud.accountId = savingsAcc.id;
  if (hBuds[1]) hBuds[1].accountId = cardAcc.id;
  CPL.db.rebuildIndexes();

  const coveredCsv = [
    'Date,Description,Signed Amount,Bank Account,Covered By Account,Covered Date',
    `2026-12-25,Car Service,-350.00,${expensesAcc.name},${savingsAcc.name},2026-12-27`,
    `2026-12-26,Gym,-40.00,${expensesAcc.name},${savingsAcc.name},`
  ].join('\n');
  const parsedCovered = CPL.csv.parseTransactionsCSV(coveredCsv);
  assert.strictEqual(parsedCovered.transactions[0].coveredByAccountId, savingsAcc.id);
  assert.strictEqual(parsedCovered.transactions[0].coveredDate, '2026-12-27');
  assert.strictEqual(parsedCovered.transactions[1].coveredByAccountId, savingsAcc.id);
  assert.strictEqual(parsedCovered.transactions[1].coveredDate, '');

  CPL.state.transactions = parsedCovered.transactions;
  CPL.state.transactions[0].categoryId = hCat.id;
  CPL.state.transactions[0].subcategoryId = hSub.id;
  CPL.state.transactions[0].budgetId = hBud.id;
  CPL.db.rebuildIndexes();
  CPL.app.switchView('transactions');
  const coveredListHtml = elements.txListContainer.innerHTML;
  assert.ok(
    coveredListHtml.includes(`class="covered-pill tabular" title="Covered by transfer">27/12 ${savingsAcc.name} &gt; ${expensesAcc.name}</span>`),
    'Expected DD/MM X > Y covered pill on transaction list'
  );
  assert.ok(
    coveredListHtml.includes(`class="covered-pill tabular" title="Covered by transfer">${savingsAcc.name} &gt; ${expensesAcc.name}</span>`),
    'Expected X > Y covered pill when coveredDate is blank'
  );

  // Budget item allocated account badge in Edit Transaction modal
  CPL.app.openTxModal(CPL.state.transactions[0]);
  assert.strictEqual(elements.txBudgetAccountHint.hidden, false);
  assert.strictEqual(elements.txBudgetAccountHint.textContent, `Account: ${savingsAcc.name}`);
  assert.ok(
    elements.txBudgetAccountHint.classList.contains('is-mismatch'),
    'Should highlight badge when budget item account differs from transaction account'
  );
  // Switching transaction account to match budget item account clears mismatch state
  elements.txAccount.value = savingsAcc.id;
  CPL.app.updateTxBudgetAccountHint();
  assert.ok(!elements.txBudgetAccountHint.classList.contains('is-mismatch'));
  // Clearing budget item hides badge
  elements.txBudgetItem.value = '';
  CPL.app.updateTxBudgetAccountHint();
  assert.strictEqual(elements.txBudgetAccountHint.hidden, true);
  CPL.utils.closeDialog(elements.txDialog);
  console.log('✓ Covered-by (DD/MM X > Y) & budget item allocated-account badge passed');

  // 4i. Tab order (Welcome -> Budgets -> Transactions) & smart startup default view (budgetsCustomized flag)
  const navOrder = [...html.matchAll(/class="nav-btn[^"]*"\s+data-view="([^"]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(navOrder, ['welcome', 'budgets', 'transactions']);
  // Transactions exist -> 'transactions'
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'transactions');
  // Fresh defaults (no txns, budgetsCustomized: false) -> 'welcome'
  CPL.db.seedDefaults();
  assert.strictEqual(CPL.state.settings.budgetsCustomized, false);
  assert.strictEqual(CPL.db.inferBudgetsCustomized(), false);
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'welcome');
  // Setting monthly income via setMonthlyIncome marks budgetsCustomized: true -> 'budgets'
  const incRes = await CPL.budget.setMonthlyIncome('2026-12', '5000');
  assert.strictEqual(incRes.cents, 500000);
  assert.strictEqual(incRes.saved, true);
  assert.strictEqual(CPL.state.settings.budgetsCustomized, true);
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'budgets');
  // Add a transaction -> 'transactions'
  CPL.state.transactions.push(CPL.db.sanitizeTransaction({ amountCents: 1000, description: 'Coffee' }));
  assert.strictEqual(CPL.app.getDefaultStartupView(), 'transactions');
  console.log('✓ Tab order & smart default startup view passed');

  // 4j. Single-column Budget Accounts & per-account colors across all views
  assert.ok(
    /\.budget-accounts-grid\s*\{[^}]*flex-direction:\s*column/.test(css),
    'Budget accounts list should stack one account per line'
  );
  assert.strictEqual(CPL.utils.getAccountTint(''), null);
  assert.strictEqual(CPL.utils.getAccountTint('not-hex'), null);
  const blueTint = CPL.utils.getAccountTint('#2563eb');
  assert.ok(blueTint && blueTint.accent === '#2563eb' && /^#[0-9a-f]{6}$/.test(blueTint.bg) && /^#[0-9a-f]{6}$/.test(blueTint.border));
  assert.strictEqual(CPL.db.sanitizeAccount({ name: 'Visa', color: '#09F' }).color, '#0099ff');
  assert.strictEqual(CPL.db.sanitizeAccount({ name: 'Visa', color: 'javascript:bad' }).color, '');

  CPL.db.seedDefaults();
  const cAcc1 = CPL.state.accounts[0]; // Checking
  const cAcc2 = CPL.state.accounts[1]; // Savings
  cAcc1.color = '#16a34a';
  cAcc2.color = '#2563eb';
  const cBud = CPL.state.budgets[0];
  const cSub = CPL.idx.subcategoriesById.get(cBud.subcategoryId);
  cBud.accountId = cAcc2.id;
  cBud.allocCents = 25000;
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({
      date: '2026-12-26',
      type: 'expense',
      amountCents: 4500,
      description: 'Groceries',
      accountId: cAcc1.id,
      coveredByAccountId: cAcc2.id,
      coveredDate: '2026-12-27',
      categoryId: cSub.categoryId,
      subcategoryId: cSub.id,
      budgetId: cBud.id
    })
  ];
  CPL.db.rebuildIndexes();

  const greenTint = CPL.utils.getAccountTint('#16a34a');
  // Budgets tab: Account Totals single-column tinted rows + Budget Item pill + Account Breakdown Chart color
  CPL.state.budgetMonth = '2026-12';
  CPL.state.budgetChartMode = 'account';
  CPL.app.switchView('budgets');
  const accGridHtml = elements.budgetAccountsGrid.innerHTML;
  assert.ok(accGridHtml.includes('class="budget-account-tile has-color"'), 'Colored account tile must have .has-color');
  assert.ok(accGridHtml.includes(`background-color:${blueTint.bg};border-color:${blueTint.border};border-left-color:#2563eb`), 'Account Totals row must carry light tint and left accent');
  assert.ok(accGridHtml.includes('class="budget-account-main"'), 'Account Totals row must use single-line horizontal layout');
  assert.ok(
    elements.budgetListContainer.innerHTML.includes(`class="budget-account-pill" style="background-color:${blueTint.bg};border-color:${blueTint.border};color:${blueTint.text}"`),
    'Budget item account pill must show account light tint'
  );
  assert.ok(elements.budgetChartBody.innerHTML.includes('stroke="#2563eb"'), 'Account Breakdown Chart should use allocated account color');

  // Transactions tab: account pill, covered-by pill & active account filter chip
  CPL.state.filters.accountIds = [cAcc1.id];
  CPL.app.switchView('transactions');
  const coloredTxHtml = elements.txListContainer.innerHTML;
  assert.ok(
    coloredTxHtml.includes(`class="tx-acc-tag" style="background-color:${greenTint.bg};border-color:${greenTint.border};color:${greenTint.text}"`),
    'Transaction account pill must show light tint'
  );
  assert.ok(
    coloredTxHtml.includes(`class="covered-pill tabular" style="background-color:${blueTint.bg};border-color:${blueTint.border};color:${blueTint.text}"`),
    'Covered-by pill must show covering account light tint'
  );
  assert.ok(
    elements.activeFilterChips.innerHTML.includes(`style="background-color:${greenTint.bg};border-color:${greenTint.border};color:${greenTint.text}"`),
    'Active account filter chip must show account light tint'
  );
  CPL.state.filters.accountIds = [];

  // Edit Transaction modal: budget item allocated-account badge tints on match, clears tint on mismatch
  CPL.app.openTxModal(CPL.state.transactions[0]);
  assert.strictEqual(elements.txBudgetAccountHint.classList.contains('is-mismatch'), true);
  assert.strictEqual(elements.txBudgetAccountHint.style.backgroundColor, '', 'Mismatch warning must keep amber warning style');
  elements.txAccount.value = cAcc2.id;
  CPL.app.updateTxBudgetAccountHint();
  assert.strictEqual(elements.txBudgetAccountHint.classList.contains('is-mismatch'), false);
  assert.strictEqual(elements.txBudgetAccountHint.style.backgroundColor, blueTint.bg, 'Matched budget item badge should show account light tint');
  CPL.utils.closeDialog(elements.txDialog);

  // Settings -> Accounts UI
  CPL.app.renderManageAccounts();
  assert.ok(elements.accountsList.innerHTML.includes('data-acc-color value="#2563eb"'));
  assert.ok(elements.accountsList.innerHTML.includes('data-acc-hex value="#2563eb"'));
  assert.ok(elements.accountsList.innerHTML.includes(`class="manage-account-pill" style="background-color:${blueTint.bg};border-color:${blueTint.border};color:${blueTint.text}"`));
  console.log('✓ Single-column budget accounts & per-account color tinting passed');

  // 4k. Independent scroll position per tab
  CPL.state.viewScrollY = {};
  CPL.app.switchView('budgets', { resetScroll: true });
  assert.strictEqual(sandbox.scrollY, 0);
  // Scroll halfway down Budgets, switch to Transactions -> Transactions starts at top (0)
  sandbox.scrollY = 640;
  CPL.app.switchView('transactions');
  assert.strictEqual(CPL.state.viewScrollY.budgets, 640);
  assert.strictEqual(sandbox.scrollY, 0, 'Unscrolled tab should start at top');
  // Scroll Transactions slightly, switch back to Budgets -> Budgets restores 640
  sandbox.scrollY = 210;
  CPL.app.switchView('budgets');
  assert.strictEqual(CPL.state.viewScrollY.transactions, 210);
  assert.strictEqual(sandbox.scrollY, 640, 'Returning to Budgets must restore its scrollY');
  assert.ok(mainWrap.classList.contains('is-restoring-scroll'), 'Should disable content-visibility skipping during deep restore');
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(!mainWrap.classList.contains('is-restoring-scroll'), 'Should re-enable content-visibility:auto after frame commits');
  // Switch back to Transactions -> restores 210
  CPL.app.switchView('transactions');
  assert.strictEqual(sandbox.scrollY, 210, 'Returning to Transactions must restore its scrollY');
  // Jumping with resetScroll: true scrolls target to top while preserving other tabs
  CPL.app.switchView('budgets');
  assert.strictEqual(sandbox.scrollY, 640);
  CPL.app.switchView('transactions', { resetScroll: true });
  assert.strictEqual(sandbox.scrollY, 0);
  assert.strictEqual(CPL.state.viewScrollY.budgets, 640);
  console.log('✓ Independent per-tab scroll preservation passed');

  // 4l. Multi-account filter & Include covered by toggle
  const cAcc3 = CPL.state.accounts[2]; // Credit Card
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({ id: 'tx_f_a1', date: '2026-12-27', type: 'expense', amountCents: 1000, description: 'From Checking, covered by Savings', accountId: cAcc1.id, coveredByAccountId: cAcc2.id, coveredDate: '2026-12-27' }),
    CPL.db.sanitizeTransaction({ id: 'tx_f_a2', date: '2026-12-26', type: 'expense', amountCents: 2000, description: 'Direct from Savings', accountId: cAcc2.id, coveredByAccountId: '' }),
    CPL.db.sanitizeTransaction({ id: 'tx_f_a3', date: '2026-12-25', type: 'expense', amountCents: 3000, description: 'Direct from Card', accountId: cAcc3.id, coveredByAccountId: '' })
  ];
  CPL.db.rebuildIndexes();

  // Filter by Savings with includeCovered=true (default) -> matches both Direct from Savings AND covered by Savings
  CPL.state.filters.accountIds = [cAcc2.id];
  CPL.state.filters.includeCovered = true;
  CPL.app.renderFilterDropdowns();
  CPL.app.renderAll();
  assert.deepStrictEqual(
    Array.from(CPL.app.getFilteredTransactions().map((t) => t.id)),
    ['tx_f_a1', 'tx_f_a2'],
    'Account filter with includeCovered=true must include covered-by transactions'
  );
  assert.ok(elements.filterAccountPills.innerHTML.includes(`data-filter-account-id="${cAcc2.id}" aria-pressed="true"`));
  assert.ok(elements.filterActiveText.textContent.includes('incl. covered by'));

  // Toggle includeCovered=false -> excludes covered-by transaction and shows Direct only chip
  CPL.state.filters.includeCovered = false;
  CPL.app.renderAll();
  assert.deepStrictEqual(
    Array.from(CPL.app.getFilteredTransactions().map((t) => t.id)),
    ['tx_f_a2'],
    'Account filter with includeCovered=false must match only direct transactions'
  );
  assert.ok(elements.activeFilterChips.innerHTML.includes('Direct only (excl. covered)'));
  assert.ok(elements.filterActiveText.textContent.includes('direct account only'));

  // Multi-account filter: Savings + Credit Card with includeCovered=true -> matches all 3 transactions
  CPL.state.filters.accountIds = [cAcc2.id, cAcc3.id];
  CPL.state.filters.includeCovered = true;
  CPL.app.renderFilterDropdowns();
  CPL.app.renderAll();
  assert.deepStrictEqual(
    Array.from(CPL.app.getFilteredTransactions().map((t) => t.id)),
    ['tx_f_a1', 'tx_f_a2', 'tx_f_a3'],
    'Multi-account filter with includeCovered=true must match any selected account or covered-by account'
  );
  assert.strictEqual(elements.filterCountBadge.textContent, '2');
  assert.ok(elements.activeFilterChips.innerHTML.includes(`data-account-id="${cAcc2.id}"`));
  assert.ok(elements.activeFilterChips.innerHTML.includes(`data-account-id="${cAcc3.id}"`));

  // Multi-account filter with includeCovered=false -> matches only direct Savings & Card txns
  CPL.state.filters.includeCovered = false;
  CPL.app.renderAll();
  assert.deepStrictEqual(
    Array.from(CPL.app.getFilteredTransactions().map((t) => t.id)),
    ['tx_f_a2', 'tx_f_a3'],
    'Multi-account filter with includeCovered=false must exclude covered-by-only matches'
  );
  console.log('✓ Multi-account filter & Include covered by toggle passed');

  // 4m. Modal background scroll lock & exact scroll restoration (Android / mobile fix)
  assert.ok(/\.modal-body\s*\{[^}]*overscroll-behavior:\s*contain/.test(css), 'Expected overscroll-behavior: contain on .modal-body');
  assert.ok(/body\.modal-open\s*\{[^}]*position:\s*fixed/.test(css), 'Expected fixed background scroll lock on body.modal-open');
  CPL.utils.closeDialog(elements.txDialog);
  assert.ok(!bodyEl.classList.contains('modal-open'), 'Body should be unlocked before opening modal');

  sandbox.scrollY = 520;
  CPL.app.openTxModal(CPL.state.transactions[0]);
  assert.ok(docEl.classList.contains('modal-open'), 'documentElement must lock scroll while modal is open');
  assert.ok(bodyEl.classList.contains('modal-open'), 'body must lock scroll while modal is open');
  assert.strictEqual(bodyEl.style.top, '-520px', 'Fixed body offset must hold visual position behind modal');
  assert.strictEqual(CPL.utils.getPageScrollY(), 520);
  // Simulate mobile viewport reporting scrollY=0 while body is position:fixed
  sandbox.scrollY = 0;
  CPL.utils.closeDialog(elements.txDialog);
  assert.ok(!docEl.classList.contains('modal-open'));
  assert.ok(!bodyEl.classList.contains('modal-open'));
  assert.strictEqual(bodyEl.style.top, '');
  assert.strictEqual(sandbox.scrollY, 520, 'Closing modal must restore exact scroll position');

  // Native Escape / Android Back close (fires close event directly without closeDialog wrapper)
  sandbox.scrollY = 380;
  CPL.app.openTxModal(CPL.state.transactions[0]);
  assert.strictEqual(bodyEl.style.top, '-380px');
  sandbox.scrollY = 0;
  elements.txDialog.close();
  assert.ok(!bodyEl.classList.contains('modal-open'), 'Native Escape/Back close must unlock body scroll');
  assert.strictEqual(sandbox.scrollY, 380, 'Native Escape/Back close must restore exact scroll position');
  console.log('✓ Modal background scroll lock & exact scroll restoration passed');

  // 4n. Global account ordering (manual / alpha / amount) & 3-column 2-row spend history bars in Desc + Details
  assert.ok(css.includes('.spend-month-grid'), 'Expected 3-column .spend-month-grid CSS');
  assert.ok(css.includes('.spend-month-line'), 'Expected single-line .spend-month-line CSS');
  assert.ok(css.includes('.spend-month-bar-fill'), 'Expected mini spend bar CSS');
  assert.ok(css.includes('.budget-list.view-standard .subbudget-row'), 'Expected compact Standard sub-budget CSS');
  assert.ok(!css.includes('.subbudget-row-spent'), 'Removed .subbudget-row-spent CSS should not remain');
  assert.ok(!css.includes('.budget-progress'), 'Old .budget-progress CSS should be removed');

  // Configure 3 accounts with distinct names & budget allocations so manual, alpha, and amount orders all differ
  cAcc1.name = 'Zeta Everyday';
  cAcc1.sortOrder = 0;
  cAcc2.name = 'Alpha Savings';
  cAcc2.sortOrder = 1;
  cAcc3.name = 'Mid Card';
  cAcc3.sortOrder = 2;

  const sortCat = CPL.state.categories[0];
  const sortSub = CPL.db.getSubcategoriesForCat(sortCat.id)[0];
  const sortBuds = [
    CPL.db.sanitizeBudget({ id: 'bud_sort_z', subcategoryId: sortSub.id, name: 'Groceries', description: 'Weekly food', accountId: cAcc1.id, allocType: 'fixed', allocPeriod: 'month', allocCents: 10000, sortOrder: 0 }),
    CPL.db.sanitizeBudget({ id: 'bud_sort_a', subcategoryId: sortSub.id, name: 'Emergency Fund', description: 'Reserve', accountId: cAcc2.id, allocType: 'fixed', allocPeriod: 'month', allocCents: 25000, sortOrder: 1 }),
    CPL.db.sanitizeBudget({ id: 'bud_sort_m', subcategoryId: sortSub.id, name: 'Bills', description: 'Card bills', accountId: cAcc3.id, allocType: 'fixed', allocPeriod: 'month', allocCents: 50000, sortOrder: 2 })
  ];
  CPL.state.budgets = sortBuds;
  CPL.state.budgetMonth = '2026-12';
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({ id: 'tx_sh_oct', date: '2026-10-12', type: 'expense', amountCents: 2000, description: 'Oct shop', accountId: cAcc1.id, categoryId: sortCat.id, subcategoryId: sortSub.id, budgetId: 'bud_sort_z' }),
    CPL.db.sanitizeTransaction({ id: 'tx_sh_nov', date: '2026-11-12', type: 'expense', amountCents: 9000, description: 'Nov shop', accountId: cAcc1.id, categoryId: sortCat.id, subcategoryId: sortSub.id, budgetId: 'bud_sort_z' }),
    CPL.db.sanitizeTransaction({ id: 'tx_sh_dec', date: '2026-12-12', type: 'expense', amountCents: 12000, description: 'Dec shop', accountId: cAcc1.id, categoryId: sortCat.id, subcategoryId: sortSub.id, budgetId: 'bud_sort_z' })
  ];
  CPL.state.settings.budgetChartCollapsed = false;
  CPL.state.settings.budgetAccountsCollapsed = false;
  CPL.state.budgetChartMode = 'account';
  CPL.db.rebuildIndexes();

  const assertOrderInHtml = (htmlStr, names, label) => {
    let prevPos = -1;
    for (const nm of names) {
      const pos = htmlStr.indexOf(nm);
      assert.ok(pos > prevPos, `${label}: expected "${nm}" after index ${prevPos}, got ${pos}`);
      prevPos = pos;
    }
  };

  // Manual order: Zeta Everyday -> Alpha Savings -> Mid Card
  await CPL.app.setAccountSort('manual');
  CPL.app.switchView('budgets');
  assert.deepStrictEqual(
    Array.from(CPL.db.getOrderedAccounts().map((a) => a.name)),
    ['Zeta Everyday', 'Alpha Savings', 'Mid Card']
  );
  assertOrderInHtml(elements.budgetAccountsGrid.innerHTML, ['Zeta Everyday', 'Alpha Savings', 'Mid Card'], 'Manual Budget Accounts');
  assertOrderInHtml(elements.budgetChartBody.innerHTML, ['Zeta Everyday', 'Alpha Savings', 'Mid Card'], 'Manual Account Chart');
  assertOrderInHtml(elements.filterAccountPills.innerHTML, ['Zeta Everyday', 'Alpha Savings', 'Mid Card'], 'Manual Filter Pills');
  assertOrderInHtml(elements.accountsList.innerHTML, ['Zeta Everyday', 'Alpha Savings', 'Mid Card'], 'Manual Settings Accounts');
  assert.ok(elements.accountsList.innerHTML.includes('data-action="move-account-up"'), 'Manual sort should show reorder buttons in Settings');
  CPL.app.openTxModal();
  assertOrderInHtml(elements.txAccount.innerHTML, ['Zeta Everyday', 'Alpha Savings', 'Mid Card'], 'Manual txAccount select');
  CPL.utils.closeDialog(elements.txDialog);
  CPL.budget.openBudgetItemModal({ mode: 'edit-item', catId: sortCat.id, subId: sortSub.id, budgetId: 'bud_sort_z' });
  assertOrderInHtml(elements.budgetItemAccount.innerHTML, ['Zeta Everyday', 'Alpha Savings', 'Mid Card'], 'Manual budgetItemAccount select');
  CPL.utils.closeDialog(elements.budgetDialog);

  // Click manual move-up on Alpha Savings (index 1 -> 0) and verify reorder propagates everywhere
  const moveUpRow = { dataset: { id: cAcc2.id } };
  const moveUpBtn = { dataset: { action: 'move-account-up' }, closest: (sel) => (sel === '.manage-item' ? moveUpRow : sel === 'button[data-action]' ? moveUpBtn : null) };
  for (const fn of elements.accountsList.listeners.click || []) {
    await fn({ target: moveUpBtn });
  }
  assert.deepStrictEqual(
    Array.from(CPL.db.getOrderedAccounts().map((a) => a.name)),
    ['Alpha Savings', 'Zeta Everyday', 'Mid Card'],
    'Manual move-up must swap sortOrder and reorder accounts'
  );
  assertOrderInHtml(elements.filterAccountPills.innerHTML, ['Alpha Savings', 'Zeta Everyday', 'Mid Card'], 'Manual moved Filter Pills');
  // Restore original manual order before alpha/amount checks
  cAcc1.sortOrder = 0; cAcc2.sortOrder = 1; cAcc3.sortOrder = 2;
  CPL.db.rebuildIndexes();

  // Alphanumeric order: Alpha Savings -> Mid Card -> Zeta Everyday
  await CPL.app.setAccountSort('alpha');
  CPL.app.switchView('budgets');
  assert.strictEqual(elements.budgetAccountSortSelect.value, 'alpha');
  assert.strictEqual(elements.accountSortSelect.value, 'alpha');
  assert.deepStrictEqual(
    Array.from(CPL.db.getOrderedAccounts().map((a) => a.name)),
    ['Alpha Savings', 'Mid Card', 'Zeta Everyday']
  );
  assertOrderInHtml(elements.budgetAccountsGrid.innerHTML, ['Alpha Savings', 'Mid Card', 'Zeta Everyday'], 'Alpha Budget Accounts');
  assertOrderInHtml(elements.budgetChartBody.innerHTML, ['Alpha Savings', 'Mid Card', 'Zeta Everyday'], 'Alpha Account Chart');
  assertOrderInHtml(elements.filterAccountPills.innerHTML, ['Alpha Savings', 'Mid Card', 'Zeta Everyday'], 'Alpha Filter Pills');
  assertOrderInHtml(elements.accountsList.innerHTML, ['Alpha Savings', 'Mid Card', 'Zeta Everyday'], 'Alpha Settings Accounts');
  assert.ok(!elements.accountsList.innerHTML.includes('data-action="move-account-up"'), 'Alpha sort should hide manual reorder buttons');
  CPL.app.openTxModal();
  assertOrderInHtml(elements.txAccount.innerHTML, ['Alpha Savings', 'Mid Card', 'Zeta Everyday'], 'Alpha txAccount select');
  CPL.utils.closeDialog(elements.txDialog);
  CPL.budget.openBudgetItemModal({ mode: 'edit-item', catId: sortCat.id, subId: sortSub.id, budgetId: 'bud_sort_z' });
  assertOrderInHtml(elements.budgetItemAccount.innerHTML, ['Alpha Savings', 'Mid Card', 'Zeta Everyday'], 'Alpha budgetItemAccount select');
  CPL.utils.closeDialog(elements.budgetDialog);

  // Amount descending order: Mid Card ($500) -> Alpha Savings ($250) -> Zeta Everyday ($100)
  await CPL.app.setAccountSort('amount');
  CPL.app.switchView('budgets');
  assert.strictEqual(elements.budgetAccountSortSelect.value, 'amount');
  assert.strictEqual(elements.accountSortSelect.value, 'amount');
  assert.deepStrictEqual(
    Array.from(CPL.db.getOrderedAccounts().map((a) => a.name)),
    ['Mid Card', 'Alpha Savings', 'Zeta Everyday']
  );
  assertOrderInHtml(elements.budgetAccountsGrid.innerHTML, ['Mid Card', 'Alpha Savings', 'Zeta Everyday'], 'Amount Budget Accounts');
  assertOrderInHtml(elements.budgetChartBody.innerHTML, ['Mid Card', 'Alpha Savings', 'Zeta Everyday'], 'Amount Account Chart');
  assertOrderInHtml(elements.filterAccountPills.innerHTML, ['Mid Card', 'Alpha Savings', 'Zeta Everyday'], 'Amount Filter Pills');
  assertOrderInHtml(elements.accountsList.innerHTML, ['Mid Card', 'Alpha Savings', 'Zeta Everyday'], 'Amount Settings Accounts');
  CPL.app.openTxModal();
  assertOrderInHtml(elements.txAccount.innerHTML, ['Mid Card', 'Alpha Savings', 'Zeta Everyday'], 'Amount txAccount select');
  CPL.utils.closeDialog(elements.txDialog);
  CPL.budget.openBudgetItemModal({ mode: 'edit-item', catId: sortCat.id, subId: sortSub.id, budgetId: 'bud_sort_z' });
  assertOrderInHtml(elements.budgetItemAccount.innerHTML, ['Mid Card', 'Alpha Savings', 'Zeta Everyday'], 'Amount budgetItemAccount select');
  CPL.utils.closeDialog(elements.budgetDialog);
  assert.strictEqual(CPL.db.sanitizeSettings({ accountSort: 'amount' }).accountSort, 'amount');
  assert.strictEqual(CPL.db.sanitizeSettings({ accountSort: 'bogus' }).accountSort, 'manual');

  // 3-month spend history: hidden in Minimal & Standard, shown in Desc & Details, oldest -> latest with mini % bars and no legacy progress bar
  CPL.app.switchView('budgets');
  CPL.state.settings.budgetViewMode = 'minimal';
  CPL.budget.renderBudgetList();
  assert.ok(!elements.budgetListContainer.innerHTML.includes('budget-spend-history'), 'Minimal mode should hide spend history');

  CPL.state.settings.budgetViewMode = 'standard';
  CPL.budget.renderBudgetList();
  assert.ok(!elements.budgetListContainer.innerHTML.includes('budget-spend-history'), 'Standard mode should hide spend history');

  CPL.state.settings.budgetViewMode = 'descriptions';
  CPL.budget.renderBudgetList();
  const descHtml = elements.budgetListContainer.innerHTML;
  assert.ok(descHtml.includes('budget-spend-history'), 'Desc mode must show 3-month spend history');
  assert.ok(descHtml.includes('spend-month-grid'), 'Desc mode must use 3-column spend-month-grid');
  assert.ok(descHtml.includes('spend-month-line'), 'Desc mode must render single-line spend-month-line rows');
  assertOrderInHtml(descHtml, ['Oct 2026', 'Nov 2026', 'Dec 2026'], 'Spend history oldest -> latest in Desc');
  assert.ok(descHtml.includes('<span class="spend-month-head">Oct</span>'), 'Compact month label should omit trailing year');
  assert.ok(descHtml.includes('<span class="spend-month-pct">20%</span>'), 'Percent label should omit parentheses');
  assert.ok(descHtml.includes('spend-month-bar-fill ok" style="width:20%"'), 'Oct 20% mini bar missing');
  assert.ok(descHtml.includes('spend-month-bar-fill warn" style="width:90%"'), 'Nov 90% warn mini bar missing');
  assert.ok(descHtml.includes('spend-month-bar-fill over" style="width:100%"'), 'Dec 120% over mini bar missing');
  assert.ok(descHtml.includes('spend-month-col is-current-month is-over-budget'), 'Latest month column should highlight over-budget');
  assert.ok(!descHtml.includes('budget-progress'), 'Legacy current-month progress bar must not render in Desc');

  CPL.state.settings.budgetViewMode = 'details';
  CPL.budget.renderBudgetList();
  const detailsHtml = elements.budgetListContainer.innerHTML;
  assert.ok(detailsHtml.includes('spend-month-grid'), 'Details mode must show 3-column spend history');
  assertOrderInHtml(detailsHtml, ['Oct 2026', 'Nov 2026', 'Dec 2026'], 'Spend history oldest -> latest in Details');
  assert.ok(!detailsHtml.includes('budget-progress'), 'Legacy current-month progress bar must not render in Details');
  console.log('✓ Global account ordering & 3-column spend history bars (Desc + Details) passed');

  // 4o. Searchable Budget Item autocomplete & Category/Sub-category auto-fill in Add/Edit Transaction modal
  const cat2 = CPL.state.categories[1] || CPL.db.sanitizeCategory({ id: 'cat_auto_2', name: 'Transport', sortOrder: 9 });
  if (!CPL.idx.categoriesById.has(cat2.id)) CPL.state.categories.push(cat2);
  let sub2 = CPL.db.getSubcategoriesForCat(cat2.id)[0];
  if (!sub2) {
    sub2 = CPL.db.sanitizeSubcategory({ id: 'sub_auto_2', categoryId: cat2.id, name: 'Vehicle', sortOrder: 0 });
    CPL.state.subcategories.push(sub2);
  }
  const autoBud = CPL.db.sanitizeBudget({
    id: 'bud_auto_ins',
    subcategoryId: sub2.id,
    name: 'Car Insurance',
    accountId: cAcc2.id,
    allocCents: 15000,
    sortOrder: 0
  });
  CPL.state.budgets.push(autoBud);
  CPL.db.rebuildIndexes();

  // Open blank Add Transaction modal -> Category is Uncategorized, yet Budget Item search is enabled
  CPL.app.openTxModal();
  assert.strictEqual(elements.txCategory.value, '');
  assert.strictEqual(elements.txSubcategory.disabled, true);
  assert.strictEqual(elements.txBudgetItemSearch.disabled, false, 'Budget Item search must be enabled even when Category is Uncategorized');
  assert.strictEqual(elements.txBudgetItem.value, '');
  assert.strictEqual(elements.txBudgetItemClearBtn.hidden, true);
  assert.strictEqual(elements.txBudgetItemMenu.hidden, true);

  // Type partial text "car ins" -> opens dropdown showing Car Insurance with Category › Sub-category path & account pill
  elements.txBudgetItemSearch.value = 'car ins';
  for (const fn of elements.txBudgetItemSearch.listeners.input || []) {
    fn({ target: elements.txBudgetItemSearch });
  }
  assert.strictEqual(elements.txBudgetItemMenu.hidden, false, 'Typing should open budget autocomplete menu');
  assert.ok(elements.txBudgetItemMenu.innerHTML.includes('Car Insurance'));
  assert.ok(elements.txBudgetItemMenu.innerHTML.includes(`${CPL.utils.escapeHtml(cat2.name)} › ${CPL.utils.escapeHtml(sub2.name)}`));
  assert.ok(elements.txBudgetItemMenu.innerHTML.includes(CPL.utils.escapeHtml(cAcc2.name)));
  assert.ok(!elements.txBudgetItemMenu.innerHTML.includes('Groceries'), 'Non-matching items should be filtered out');

  // Press Enter -> selects top match and auto-fills Category, Sub-category, Budget Item, and Account badge
  let enterPrevented = false;
  for (const fn of elements.txBudgetItemSearch.listeners.keydown || []) {
    fn({ key: 'Enter', preventDefault() { enterPrevented = true; }, stopPropagation() {} });
  }
  assert.strictEqual(enterPrevented, true, 'Enter should select option instead of submitting form');
  assert.strictEqual(elements.txBudgetItem.value, autoBud.id);
  assert.strictEqual(elements.txBudgetItemSearch.value, 'Car Insurance');
  assert.strictEqual(elements.txCategory.value, cat2.id, 'Selecting budget item must auto-fill Category');
  assert.strictEqual(elements.txSubcategory.disabled, false, 'Selecting budget item must enable Sub-category');
  assert.strictEqual(elements.txSubcategory.value, sub2.id, 'Selecting budget item must auto-fill Sub-category');
  assert.strictEqual(elements.txBudgetItemClearBtn.hidden, false);
  assert.strictEqual(elements.txBudgetItemMenu.hidden, true, 'Menu should close after selection');
  assert.strictEqual(elements.txBudgetAccountHint.hidden, false);
  assert.strictEqual(elements.txBudgetAccountHint.textContent, `Account: ${cAcc2.name}`);

  // Type partial match for item in another category ("groc") and click option -> switches Category & Sub-category too
  elements.txBudgetItemSearch.value = 'groc';
  for (const fn of elements.txBudgetItemSearch.listeners.input || []) {
    fn({ target: elements.txBudgetItemSearch });
  }
  assert.ok(elements.txBudgetItemMenu.innerHTML.includes('bud_sort_z'));
  const optClickTarget = { dataset: { budgetId: 'bud_sort_z' }, closest: (sel) => (sel === 'button[data-budget-id]' ? optClickTarget : null) };
  for (const fn of elements.txBudgetItemMenu.listeners.click || []) {
    fn({ target: optClickTarget });
  }
  assert.strictEqual(elements.txBudgetItem.value, 'bud_sort_z');
  assert.strictEqual(elements.txBudgetItemSearch.value, 'Groceries');
  assert.strictEqual(elements.txCategory.value, sortCat.id, 'Switching budget item must update Category');
  assert.strictEqual(elements.txSubcategory.value, sortSub.id, 'Switching budget item must update Sub-category');
  assert.strictEqual(elements.txBudgetAccountHint.textContent, `Account: ${cAcc1.name}`);

  // Typing gibberish then pressing Escape closes menu (without closing dialog) and restores selected budget item name
  elements.txBudgetItemSearch.value = 'zzzz-no-match';
  for (const fn of elements.txBudgetItemSearch.listeners.input || []) {
    fn({ target: elements.txBudgetItemSearch });
  }
  assert.ok(elements.txBudgetItemMenu.innerHTML.includes('No matching budget or sub-budget items'));
  let escPrevented = false;
  let escStopped = false;
  for (const fn of elements.txBudgetItemSearch.listeners.keydown || []) {
    fn({ key: 'Escape', preventDefault() { escPrevented = true; }, stopPropagation() { escStopped = true; } });
  }
  assert.strictEqual(escPrevented, true, 'Escape should prevent closing txDialog when menu is open');
  assert.strictEqual(escStopped, true);
  assert.strictEqual(elements.txBudgetItemMenu.hidden, true);
  assert.strictEqual(elements.txDialog.open, true, 'txDialog must remain open when Escape closes autocomplete menu');
  assert.strictEqual(elements.txBudgetItemSearch.value, 'Groceries', 'Unmatched typed text must revert to selected item');

  // Clear button clears budget item & hides account badge while keeping Category/Sub-category intact
  for (const fn of elements.txBudgetItemClearBtn.listeners.click || []) {
    fn({});
  }
  assert.strictEqual(elements.txBudgetItem.value, '');
  assert.strictEqual(elements.txBudgetItemSearch.value, '');
  assert.strictEqual(elements.txBudgetAccountHint.hidden, true);
  assert.strictEqual(elements.txCategory.value, sortCat.id, 'Clearing budget item keeps Category');
  assert.strictEqual(elements.txSubcategory.value, sortSub.id, 'Clearing budget item keeps Sub-category');

  // Exact typed name committed on Tab -> selects item & autofills Category + Sub-category
  elements.txBudgetItemSearch.value = 'car insurance';
  for (const fn of elements.txBudgetItemSearch.listeners.input || []) {
    fn({ target: elements.txBudgetItemSearch });
  }
  for (const fn of elements.txBudgetItemSearch.listeners.keydown || []) {
    fn({ key: 'Tab', preventDefault() {}, stopPropagation() {} });
  }
  assert.strictEqual(elements.txBudgetItem.value, autoBud.id);
  assert.strictEqual(elements.txCategory.value, cat2.id);
  assert.strictEqual(elements.txSubcategory.value, sub2.id);
  CPL.utils.closeDialog(elements.txDialog);
  console.log('✓ Searchable Budget Item autocomplete & Category/Sub-category auto-fill passed');

  // 4p. Streamlined Transactions CSV (no Type/Amount/Category/Sub-category) & globally unique Budget Item names
  const exportRows = [
    CPL.db.sanitizeTransaction({
      id: 'tx_exp_1', date: '2026-12-20', type: 'expense', amountCents: 15000,
      description: 'Renewal', vendor: 'Insurer', accountId: cAcc1.id,
      coveredByAccountId: cAcc2.id, coveredDate: '2026-12-21',
      categoryId: cat2.id, subcategoryId: sub2.id, budgetId: autoBud.id,
      transferOnly: false, highlighted: true, notes: 'Annual policy'
    }),
    CPL.db.sanitizeTransaction({
      id: 'tx_exp_2', date: '2026-12-22', type: 'income', amountCents: 250000,
      description: 'Payday', vendor: 'Employer', accountId: cAcc1.id,
      categoryId: '', subcategoryId: '', budgetId: '',
      transferOnly: false, highlighted: false, notes: ''
    })
  ];
  const csvOut = CPL.csv.buildTransactionsCSV(exportRows);
  assert.ok(csvOut.startsWith('\uFEFF'), 'Transactions CSV export must start with UTF-8 BOM for Excel emoji support');
  const csvOutLines = csvOut.slice(1).split('\r\n');
  assert.strictEqual(
    csvOutLines[0],
    'Date,Signed Amount,Description,Vendor,Bank Account,Covered By Account,Covered Date,Budget Item,Sub-budget Item,Transfer Only,Highlighted,Notes',
    'Transactions CSV header must include Sub-budget Item and exclude Type, Amount, Category, and Sub-category'
  );
  assert.ok(csvOutLines[1].includes('-150.00'), 'Expense must export as negative Signed Amount');
  assert.ok(csvOutLines[1].includes('Car Insurance'), 'Export must include unique Budget Item name');
  assert.ok(csvOutLines[2].includes('2500.00'), 'Income must export as positive Signed Amount');

  // Round-trip import: Signed Amount determines type & amount; unique Budget Item auto-fills Category & Sub-category
  const rtParsed = CPL.csv.parseTransactionsCSV(csvOut);
  assert.strictEqual(rtParsed.transactions.length, 2);
  assert.strictEqual(rtParsed.transactions[0].type, 'expense');
  assert.strictEqual(rtParsed.transactions[0].amountCents, 15000);
  assert.strictEqual(rtParsed.transactions[0].budgetId, autoBud.id);
  assert.strictEqual(rtParsed.transactions[0].subcategoryId, sub2.id, 'Budget Item must auto-fill Sub-category on CSV import');
  assert.strictEqual(rtParsed.transactions[0].categoryId, cat2.id, 'Budget Item must auto-fill Category on CSV import');
  assert.strictEqual(rtParsed.transactions[1].type, 'income');
  assert.strictEqual(rtParsed.transactions[1].amountCents, 250000);
  assert.strictEqual(rtParsed.transactions[1].budgetId, '');
  assert.strictEqual(rtParsed.transactions[1].categoryId, '');

  // Legacy Amount/Type-only CSV without Signed Amount must fail cleanly
  assert.throws(
    () => CPL.csv.parseTransactionsCSV('Date,Type,Amount,Description\n2026-12-20,expense,25.00,Old format'),
    /Signed Amount/i,
    'CSV without Signed Amount column should be rejected'
  );

  // Global Budget Item uniqueness: adding a duplicate Budget Item name in a DIFFERENT category/sub-category is rejected
  const budCountBefore = CPL.state.budgets.length;
  CPL.budget.openBudgetItemModal({ mode: 'add-item', catId: sortCat.id, subId: sortSub.id });
  elements.budgetItemName.value = 'car insurance'; // Already exists under cat2 > sub2!
  elements.budgetItemSubcategory.value = sortSub.id;
  elements.budgetAllocValue.value = '50';
  makeEl('toast').textContent = '';
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  assert.strictEqual(CPL.state.budgets.length, budCountBefore, 'Duplicate budget item across categories must be blocked');
  assert.ok(makeEl('toast').textContent.includes('must be unique'), 'Toast must explain budget item names must be unique');
  CPL.utils.closeDialog(elements.budgetDialog);

  // Editing an existing budget item to match another budget item in a different category is also blocked
  CPL.budget.openBudgetItemModal({ mode: 'edit-item', catId: sortCat.id, subId: sortSub.id, budgetId: 'bud_sort_z' });
  elements.budgetItemName.value = 'Car Insurance';
  makeEl('toast').textContent = '';
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  assert.strictEqual(CPL.idx.budgetsById.get('bud_sort_z').name, 'Groceries', 'Renaming to duplicate budget item across categories must be blocked');
  assert.ok(makeEl('toast').textContent.includes('must be unique'));
  CPL.utils.closeDialog(elements.budgetDialog);

  // Budgets CSV: deduplicates globally by Budget Item name (last row wins) & moving an existing item updates linked txns' Category & Sub-category
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({
      id: 'tx_move_csv', date: '2026-12-20', type: 'expense', amountCents: 15000,
      description: 'Renewal', accountId: cAcc1.id, categoryId: cat2.id, subcategoryId: sub2.id, budgetId: autoBud.id
    })
  ];
  CPL.db.rebuildIndexes();
  const moveBudCsv = [
    'Category,Sub-category,Budget Item,Allocation Value',
    'TempCat,TempSub,Car Insurance,100',
    'Bills,Policies,Car Insurance,180'
  ].join('\n');
  const parsedMoveBud = CPL.csv.parseBudgetsCSV(moveBudCsv);
  assert.strictEqual(parsedMoveBud.rows.length, 1, 'Duplicate Budget Item across categories in CSV must deduplicate globally');
  assert.strictEqual(parsedMoveBud.rows[0].catName, 'Bills');
  assert.strictEqual(parsedMoveBud.updatedCount, 1, 'Existing unique Budget Item moved to new Category must count as update');
  CPL.csv.applyBudgetCsvImport(parsedMoveBud, 'merge');
  CPL.db.rebuildIndexes();
  const movedBud = CPL.db.getBudgetByName('car insurance');
  assert.ok(movedBud);
  assert.strictEqual(movedBud.id, autoBud.id, 'Moving unique Budget Item via Budgets CSV must preserve relational ID');
  assert.strictEqual(CPL.db.getSubcategoryName(movedBud.subcategoryId), 'Policies');
  const linkedMovedTx = CPL.idx.txById.get('tx_move_csv');
  assert.strictEqual(linkedMovedTx.subcategoryId, movedBud.subcategoryId, 'Linked tx Sub-category must sync with moved Budget Item');
  assert.strictEqual(CPL.db.getCategoryName(linkedMovedTx.categoryId), 'Bills', 'Linked tx Category must sync with moved Budget Item');

  // UTF-8 BOM & Emoji round-trip for both Budgets CSV and Transactions CSV
  const emojiBudCsvIn = '\uFEFFCategory,Sub-category,Budget Item,Allocation Value,Description\r\n🏠 Home,⚡ Utilities,🛒 Food & Coffee ☕,300,Family 👨‍👩‍👧 groceries';
  const parsedEmojiBud = CPL.csv.parseBudgetsCSV(emojiBudCsvIn);
  CPL.csv.applyBudgetCsvImport(parsedEmojiBud, 'merge');
  CPL.db.rebuildIndexes();
  const emojiBud = CPL.db.getBudgetByName('🛒 Food & Coffee ☕');
  assert.ok(emojiBud, 'Budgets CSV import must preserve emojis in unique Budget Item names');
  assert.strictEqual(emojiBud.description, 'Family 👨‍👩‍👧 groceries');
  const exportedBudCsv = CPL.csv.buildBudgetsCSV('2026-12');
  assert.ok(exportedBudCsv.startsWith('\uFEFF'), 'Budgets CSV export must start with UTF-8 BOM for Excel');
  assert.ok(exportedBudCsv.includes('🏠 Home,⚡ Utilities,🛒 Food & Coffee ☕'), 'Budgets CSV export must preserve emojis');

  const emojiTxCsvOut = CPL.csv.buildTransactionsCSV([
    CPL.db.sanitizeTransaction({
      id: 'tx_emoji_1', date: '2026-12-27', type: 'expense', amountCents: 4250,
      description: 'Weekly shop 🛒', vendor: 'Market 🍎', accountId: cAcc1.id,
      budgetId: emojiBud.id, notes: 'Receipt 📸'
    })
  ]);
  const parsedEmojiTx = CPL.csv.parseTransactionsCSV(emojiTxCsvOut);
  assert.strictEqual(parsedEmojiTx.transactions[0].description, 'Weekly shop 🛒');
  assert.strictEqual(parsedEmojiTx.transactions[0].vendor, 'Market 🍎');
  assert.strictEqual(parsedEmojiTx.transactions[0].notes, 'Receipt 📸');
  assert.strictEqual(parsedEmojiTx.transactions[0].budgetId, emojiBud.id, 'Emoji Budget Item must resolve cleanly on import');
  assert.strictEqual(CPL.db.getCategoryName(parsedEmojiTx.transactions[0].categoryId), '🏠 Home');

  // Non-UTF-8 replacement character warning on CSV import preview
  CPL.csv.handleCsvImportSelected({
    target: { files: [{ text: 'Date,Signed Amount,Description\n2026-12-27,-10.00,Bad char \uFFFD' }], value: 'bad.csv' }
  });
  assert.ok(elements.importPreviewText.textContent.includes('CSV UTF-8'), 'Should warn when non-UTF-8 replacement chars appear');
  console.log('✓ Streamlined Transactions CSV (UTF-8 BOM + emojis + Signed Amount + unique Budget Item) & global uniqueness passed');

  // 4q. Settings Accounts layout (bigger reorder arrows, inline Rename/Remove, Clear left of color box) & Account short-form pill toggle
  assert.ok(/\.account-reorder-btn\s*\{[^}]*width:\s*30px/.test(css), 'Expected larger 30px reorder arrow buttons in styles.css');
  assert.ok(/\.account-hex-input\s*\{[^}]*width:\s*66px/.test(css), 'Expected compact 66px hex input in styles.css');

  await CPL.app.setAccountSort('manual');
  cAcc1.shortName = 'ZET';
  cAcc1.color = '#2563eb';
  cAcc2.shortName = 'SAV';
  cAcc2.color = '';
  cAcc3.shortName = '';
  CPL.db.rebuildIndexes();
  CPL.app.renderManageAccounts();

  const accListHtml = elements.accountsList.innerHTML;
  assert.ok(accListHtml.includes('class="account-reorder-btn"'), 'Should render clearer reorder arrow buttons');
  assert.ok(accListHtml.includes('class="account-manage-top"'), 'Should group account name + Rename/Remove on top row');
  assert.ok(accListHtml.includes('data-acc-short'), 'Should render short-form input for each account');
  // Verify Clear button sits BEFORE (to the left of) the color picker & hex box so hiding it never shifts color controls
  const clearPos = accListHtml.indexOf('data-action="clear-account-color"');
  const colorPos = accListHtml.indexOf('data-acc-color');
  const hexPos = accListHtml.indexOf('data-acc-hex');
  assert.ok(clearPos > -1 && clearPos < colorPos && colorPos < hexPos, 'Clear button must sit to the left of color picker & hex box');

  // Verify sanitizeAccount & sanitizeSettings for shortName and useShortAccountNames
  assert.strictEqual(CPL.db.sanitizeAccount({ id: 'a1', name: 'Everyday', shortName: '  EVD  ' }).shortName, 'EVD');
  assert.strictEqual(CPL.db.sanitizeSettings({ useShortAccountNames: true }).useShortAccountNames, true);
  assert.strictEqual(CPL.db.sanitizeSettings({}).useShortAccountNames, false);

  // Set up transaction with covered-by transfer + budget item on cAcc1 & cAcc3 (no shortName fallback)
  CPL.state.filters.accountIds = [];
  CPL.state.filters.query = '';
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({
      id: 'tx_short_1', date: '2026-12-27', type: 'expense', amountCents: 3500,
      description: 'Groceries', accountId: cAcc1.id, coveredByAccountId: cAcc2.id, coveredDate: '2026-12-27',
      categoryId: sortCat.id, subcategoryId: sortSub.id, budgetId: 'bud_sort_z'
    })
  ];
  CPL.db.rebuildIndexes();

  // Toggle OFF -> full account names on Transactions pill, Covered-by pill, and Budgets pill
  CPL.state.settings.useShortAccountNames = false;
  CPL.app.switchView('transactions');
  assert.strictEqual(elements.accountsUseShortToggle.checked, false);
  assert.strictEqual(elements.settingsUseShortAccountsToggle.checked, false);
  assert.ok(elements.txListContainer.innerHTML.includes(`>${cAcc1.name}</span>`), 'Transactions pill should show full name when toggle OFF');
  assert.ok(elements.txListContainer.innerHTML.includes(`27/12 ${cAcc2.name} &gt; ${cAcc1.name}`), 'Covered-by pill should show full names when toggle OFF');
  CPL.app.switchView('budgets');
  CPL.state.settings.budgetViewMode = 'standard';
  CPL.budget.renderBudgetList();
  assert.ok(elements.budgetListContainer.innerHTML.includes(`>${cAcc1.name}</span>`), 'Budgets pill should show full name when toggle OFF');

  // Toggle ON -> short form on Transactions pill, Covered-by X > Y pill, and Budgets pill (with full-name fallback when blank)
  CPL.state.settings.useShortAccountNames = true;
  CPL.app.switchView('transactions');
  assert.strictEqual(elements.accountsUseShortToggle.checked, true);
  assert.strictEqual(elements.settingsUseShortAccountsToggle.checked, true);
  assert.ok(elements.txListContainer.innerHTML.includes(`title="${cAcc1.name}">ZET</span>`), 'Transactions pill should show short form with full-name tooltip');
  assert.ok(elements.txListContainer.innerHTML.includes('27/12 SAV &gt; ZET'), 'Covered-by X > Y pill should show short forms');
  // Search should match short form too
  CPL.state.filters.query = 'sav';
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 1, 'Search should match account short form');
  CPL.state.filters.query = '';

  CPL.app.switchView('budgets');
  CPL.budget.renderBudgetList();
  assert.ok(elements.budgetListContainer.innerHTML.includes(`title="${cAcc1.name}">ZET</span>`), 'Budgets pill should show short form');
  assert.ok(elements.budgetListContainer.innerHTML.includes(`>${cAcc3.name}</span>`), 'Account without short form should fall back to full name');
  console.log('✓ Settings Accounts layout & Account short-form pill toggle passed');

  // 4r. Month-independent Budgets CSV (no calculated/monthly columns) & separate Month Balances CSV
  const budCsvOut = CPL.csv.buildBudgetsCSV();
  assert.ok(budCsvOut.startsWith('\uFEFF'), 'Budgets CSV must start with UTF-8 BOM');
  const budCsvHeader = budCsvOut.slice(1).split('\r\n')[0];
  assert.strictEqual(
    budCsvHeader,
    'Category,Sub-category,Budget Item,Sub-budget Item,Account,Allocation Type,Frequency,Allocation Value,Goal Date,Goal Amount,Goal Monthly Spend,Highlighted,Description',
    'Budgets CSV header must include Sub-budget Item and exclude Month, Allocated Monthly, % of Income, End of Last Month, Month Activity, and Live Balance'
  );
  assert.ok(html.includes('How CSV Export &amp; Import Works'), 'Settings Backup & Data must explain CSV behavior clearly');

  // Set up a fixed budget item ($100/mo) and a % of income item (10% of $5,000 = $500/mo) with distinct defaultPrevCents
  const fixedBud = CPL.db.getBudgetByName('Groceries');
  fixedBud.allocType = 'fixed';
  fixedBud.allocPeriod = 'month';
  fixedBud.allocCents = 10000;
  fixedBud.defaultPrevCents = 777;
  const pctBud = CPL.db.getBudgetByName('Emergency Fund');
  pctBud.allocType = 'pct_income';
  pctBud.allocPct = 10;
  pctBud.allocCents = 0;
  pctBud.defaultPrevCents = 888;
  CPL.state.months = [
    { ym: '2026-11', incomeCents: 500000, prevBalancesCents: { [fixedBud.id]: 1234 } },
    { ym: '2026-12', incomeCents: 500000, prevBalancesCents: { [fixedBud.id]: 2500, [pctBud.id]: 10000 } }
  ];
  CPL.db.rebuildIndexes();

  // Export Month Balances CSV for 2026-12 -> populates BOTH End of Last Month and Start of This Month
  const monthCsvOut = CPL.csv.buildMonthBalancesCSV('2026-12');
  assert.ok(monthCsvOut.startsWith('\uFEFF'), 'Month Balances CSV must start with UTF-8 BOM');
  const monthLines = monthCsvOut.slice(1).split('\r\n');
  assert.strictEqual(
    monthLines[0],
    'Month,Budget Item,End of Last Month,Start of This Month (if End of Last Month empty)'
  );
  // Groceries: prev = $25.00, alloc = $100.00 -> start = $125.00
  assert.ok(monthLines.some((l) => l === '2026-12,Groceries,25.00,125.00'), 'Expected populated prev & start for fixed budget');
  // Emergency Fund: prev = $100.00, 10% of $5000 = $500.00 -> start = $600.00
  assert.ok(monthLines.some((l) => l === '2026-12,Emergency Fund,100.00,600.00'), 'Expected populated prev & start for pct_income budget');

  // Import Month Balances CSV testing:
  // 1) Explicit 0.00 in End of Last Month wins over Start of This Month (0 is NOT treated as empty)
  // 2) Blank End of Last Month derives from Start of This Month using month's income (for % of income too!)
  // 3) Unknown budget item is skipped & reported
  const monthCsvIn = [
    'Month,Budget Item,End of Last Month,Start of This Month (if End of Last Month empty)',
    '2026-12,Groceries,0.00,999.00',
    '2026-12,Emergency Fund,,750.00',
    '2026-12,Does Not Exist,50.00,'
  ].join('\n');
  CPL.csv.handleMonthCsvImportSelected({ target: { files: [{ text: monthCsvIn }], value: 'month.csv' } });
  assert.strictEqual(elements.importModeBox.hidden, false);
  assert.ok(elements.importPreviewText.textContent.includes('1 calculated from Start of This Month'));
  assert.ok(elements.importPreviewText.textContent.includes('1 skipped (unknown budget item: Does Not Exist)'));

  await CPL.csv.applyImport('merge');
  const decRec = CPL.state.months.find((m) => m.ym === '2026-12');
  const novRec = CPL.state.months.find((m) => m.ym === '2026-11');
  assert.strictEqual(decRec.prevBalancesCents[fixedBud.id], 0, 'Explicit 0.00 End of Last Month must be respected (not overwritten by Start)');
  assert.strictEqual(decRec.prevBalancesCents[pctBud.id], 25000, 'Blank End of Last Month must derive Start ($750) - Alloc ($500) = $250');
  assert.strictEqual(fixedBud.defaultPrevCents, 777, 'Month CSV import must NOT overwrite defaultPrevCents');
  assert.strictEqual(pctBud.defaultPrevCents, 888, 'Month CSV import must NOT overwrite defaultPrevCents');
  assert.strictEqual(novRec.prevBalancesCents[fixedBud.id], 1234, 'Other months must remain untouched');

  // Replace mode replaces only listed month's prevBalancesCents while preserving incomeCents & other months
  const replaceMoCsv = [
    'Month,Budget Item,End of Last Month,Start of This Month (if End of Last Month empty)',
    '2026-12,Groceries,,320.00'
  ].join('\n');
  const parsedReplaceMo = CPL.csv.parseMonthBalancesCSV(replaceMoCsv);
  CPL.csv.applyMonthBalancesCsvImport(parsedReplaceMo, 'replace');
  CPL.db.rebuildIndexes();
  assert.strictEqual(decRec.incomeCents, 500000, 'Month replace must preserve month incomeCents');
  assert.strictEqual(decRec.prevBalancesCents[fixedBud.id], 22000, 'Derived $320 - $100 = $220');
  assert.strictEqual(pctBud.id in decRec.prevBalancesCents, false, 'Omitted item cleared in replaced month');
  assert.strictEqual(novRec.prevBalancesCents[fixedBud.id], 1234, 'Other months unaffected by replace');
  console.log('✓ Month-independent Budgets CSV & separate Month Balances CSV passed');

  // 4s. Budget-item-scoped Transaction Description autofill
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({
      id: 'tx_desc_1', date: '2026-12-10', type: 'expense', amountCents: 6500,
      description: 'weekly shop', accountId: cAcc1.id, budgetId: fixedBud.id, createdAt: 1000
    }),
    CPL.db.sanitizeTransaction({
      id: 'tx_desc_2', date: '2026-12-20', type: 'expense', amountCents: 7200,
      description: 'Weekly shop', accountId: cAcc1.id, budgetId: fixedBud.id, createdAt: 2000
    }),
    CPL.db.sanitizeTransaction({
      id: 'tx_desc_3', date: '2026-12-22', type: 'expense', amountCents: 1850,
      description: 'Fruit & veg', accountId: cAcc1.id, budgetId: fixedBud.id, createdAt: 3000
    }),
    CPL.db.sanitizeTransaction({
      id: 'tx_desc_other', date: '2026-12-25', type: 'expense', amountCents: 12000,
      description: 'Hospital visit', accountId: cAcc2.id, budgetId: pctBud.id, createdAt: 4000
    })
  ];
  CPL.db.rebuildIndexes();

  // Direct suggestion helper checks: case-insensitive dedup keeps latest casing, counts frequency, scopes to budget item
  CPL.state.editingTxId = null;
  const grocSugs = CPL.app.getTxDescSuggestions(fixedBud.id, '');
  assert.strictEqual(grocSugs.length, 2, 'Groceries should have 2 unique descriptions');
  assert.strictEqual(grocSugs[0].text, 'Weekly shop', 'Most frequent description should rank first with latest casing');
  assert.strictEqual(grocSugs[0].count, 2);
  assert.strictEqual(grocSugs[1].text, 'Fruit & veg');
  assert.strictEqual(grocSugs[1].count, 1);

  // Blank Add Transaction modal with no Budget Item selected -> focusing/typing keeps description menu hidden
  CPL.app.openTxModal();
  assert.strictEqual(elements.txBudgetItem.value, '');
  assert.strictEqual(elements.txDescMenu.hidden, true);
  for (const fn of elements.txDescription.listeners.focus || []) fn({ target: elements.txDescription });
  assert.strictEqual(elements.txDescMenu.hidden, true, 'Description menu must stay hidden when no Budget Item is selected');

  // Select Groceries -> focusing Description opens menu scoped to Groceries only
  CPL.app.selectTxBudgetItem(fixedBud.id);
  for (const fn of elements.txDescription.listeners.focus || []) fn({ target: elements.txDescription });
  assert.strictEqual(elements.txDescMenu.hidden, false, 'Focusing Description with a selected Budget Item should show suggestions');
  assert.ok(elements.txDescMenu.innerHTML.includes('From Groceries'), 'Menu should show budget item header');
  assert.ok(elements.txDescMenu.innerHTML.includes('Weekly shop') && elements.txDescMenu.innerHTML.includes('2×'));
  assert.ok(elements.txDescMenu.innerHTML.includes('Fruit &amp; veg'));
  assert.ok(!elements.txDescMenu.innerHTML.includes('Hospital visit'), 'Must not suggest descriptions from other budget items');

  // Typing "fru" filters to "Fruit & veg" only
  elements.txDescription.value = 'fru';
  for (const fn of elements.txDescription.listeners.input || []) fn({ target: elements.txDescription });
  assert.strictEqual(elements.txDescMenu.hidden, false);
  assert.ok(elements.txDescMenu.innerHTML.includes('Fruit &amp; veg'));
  assert.ok(!elements.txDescMenu.innerHTML.includes('Weekly shop'));

  // Clicking suggestion fills Description and closes menu
  const descOptTarget = { dataset: { desc: 'Fruit & veg' }, closest: (sel) => (sel === 'button[data-desc]' ? descOptTarget : null) };
  for (const fn of elements.txDescMenu.listeners.click || []) fn({ target: descOptTarget });
  assert.strictEqual(elements.txDescription.value, 'Fruit & veg');
  assert.strictEqual(elements.txDescMenu.hidden, true, 'Menu should close after clicking a suggestion');

  // Typing a sole exact match hides menu automatically
  elements.txDescription.value = 'Weekly shop';
  for (const fn of elements.txDescription.listeners.input || []) fn({ target: elements.txDescription });
  assert.strictEqual(elements.txDescMenu.hidden, true, 'Menu should hide when user has already typed the sole exact match');

  // Pressing Enter while menu is open WITHOUT arrow highlight does NOT hijack custom typed text
  elements.txDescription.value = 'week';
  for (const fn of elements.txDescription.listeners.input || []) fn({ target: elements.txDescription });
  assert.strictEqual(elements.txDescMenu.hidden, false);
  let descEnterNoArrowPrevented = false;
  for (const fn of elements.txDescription.listeners.keydown || []) {
    fn({ key: 'Enter', preventDefault() { descEnterNoArrowPrevented = true; }, stopPropagation() {} });
  }
  assert.strictEqual(descEnterNoArrowPrevented, false, 'Enter without arrow highlight must not hijack custom description');
  assert.strictEqual(elements.txDescription.value, 'week');

  // ArrowDown highlights first option and Enter fills it
  let descArrowPrevented = false;
  let descEnterWithArrowPrevented = false;
  for (const fn of elements.txDescription.listeners.keydown || []) {
    fn({ key: 'ArrowDown', preventDefault() { descArrowPrevented = true; }, stopPropagation() {} });
  }
  assert.strictEqual(descArrowPrevented, true);
  for (const fn of elements.txDescription.listeners.keydown || []) {
    fn({ key: 'Enter', preventDefault() { descEnterWithArrowPrevented = true; }, stopPropagation() {} });
  }
  assert.strictEqual(descEnterWithArrowPrevented, true, 'Enter after ArrowDown should accept highlighted suggestion');
  assert.strictEqual(elements.txDescription.value, 'Weekly shop');
  assert.strictEqual(elements.txDescMenu.hidden, true);

  // Escape closes description menu without closing txDialog
  elements.txDescription.value = '';
  for (const fn of elements.txDescription.listeners.input || []) fn({ target: elements.txDescription });
  assert.strictEqual(elements.txDescMenu.hidden, false);
  let descEscPrevented = false;
  let descEscStopped = false;
  for (const fn of elements.txDescription.listeners.keydown || []) {
    fn({ key: 'Escape', preventDefault() { descEscPrevented = true; }, stopPropagation() { descEscStopped = true; } });
  }
  assert.strictEqual(descEscPrevented, true);
  assert.strictEqual(descEscStopped, true);
  assert.strictEqual(elements.txDescMenu.hidden, true);
  assert.strictEqual(elements.txDialog.open, true, 'txDialog must stay open when Escape closes description menu');
  CPL.utils.closeDialog(elements.txDialog);

  // Editing an existing transaction excludes its own unique description (only suggests from other transactions)
  CPL.app.openTxModal(CPL.idx.txById.get('tx_desc_3'));
  const editSugs = CPL.app.getTxDescSuggestions(fixedBud.id, '');
  assert.strictEqual(editSugs.length, 1, 'Editing tx should exclude its own unique description');
  assert.strictEqual(editSugs[0].text, 'Weekly shop');
  CPL.utils.closeDialog(elements.txDialog);
  console.log('✓ Budget-item-scoped Transaction Description autofill passed');

  // 4t. v2.21.1 Review Fixes: month-scoped prev balance, strict sanitizers, CSV ID dedup, JSON unique merge, Collapse All sync & a11y
  // 1) Editing End of Last Month in Budget modal updates ONLY the viewed month (never overwrites defaultPrevCents or other months)
  CPL.state.budgetMonth = '2026-12';
  fixedBud.defaultPrevCents = 777;
  const novBefore = CPL.idx.monthsByYm.get('2026-11').prevBalancesCents[fixedBud.id];
  CPL.budget.openBudgetItemModal({ mode: 'edit-item', catId: sortCat.id, subId: sortSub.id, budgetId: fixedBud.id });
  elements.budgetPrevBalance.value = '450.00';
  CPL.budget.updateBudgetAllocPreview('prev');
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  assert.strictEqual(CPL.idx.monthsByYm.get('2026-12').prevBalancesCents[fixedBud.id], 45000, 'Viewed month prev balance should update to $450');
  assert.strictEqual(fixedBud.defaultPrevCents, 777, 'Editing End of Last Month must NOT overwrite defaultPrevCents');
  assert.strictEqual(CPL.idx.monthsByYm.get('2026-11').prevBalancesCents[fixedBud.id], novBefore, 'Other months must remain untouched');
  CPL.utils.closeDialog(elements.budgetDialog);

  // 2) Strict sanitizers: reject invalid months (00 / 13), empty-string numbers, null txs, and unknown settings keys
  assert.strictEqual(CPL.db.sanitizeMonth({ ym: '2026-00', incomeCents: 100 }), null);
  assert.strictEqual(CPL.db.sanitizeMonth({ ym: '2026-13', incomeCents: 100 }), null);
  const cleanMo = CPL.db.sanitizeMonth({ ym: '2026-10', incomeCents: '', prevBalancesCents: { b1: '', b2: null, b3: 500 } });
  assert.strictEqual(cleanMo.incomeCents, null, 'Empty string incomeCents must become null, not 0');
  assert.deepStrictEqual({ ...cleanMo.prevBalancesCents }, { b3: 500 }, 'Blank/null prevBalancesCents entries must be ignored');
  assert.strictEqual(CPL.db.sanitizeTransaction(null), null, 'sanitizeTransaction must safely return null for non-objects');
  const cleanSet = CPL.db.sanitizeSettings({ budgetViewMode: 'bogus', budgetSort: 'hack', currency: '  AUD  ', strayKey: 99 });
  assert.strictEqual(cleanSet.budgetViewMode, 'standard');
  assert.strictEqual(cleanSet.budgetSort, 'manual');
  assert.strictEqual(cleanSet.currency, 'AUD');
  assert.strictEqual('strayKey' in cleanSet, false, 'sanitizeSettings must strip unknown keys');

  // 3) Transactions CSV: intra-CSV duplicate IDs + merge with Skip Duplicates OFF must never create duplicate IDs; unknown budget warns in preview
  const existingTxId = CPL.state.transactions[0].id;
  const dupIdCsv = [
    'ID,Date,Signed Amount,Description,Budget Item',
    `${existingTxId},2026-12-27,-12.50,Re-imported item,Unknown Bucket XYZ`,
    `${existingTxId},2026-12-27,-14.00,Second same ID row,Groceries`
  ].join('\n');
  CPL.csv.handleCsvImportSelected({ target: { files: [{ text: dupIdCsv }], value: 'dups.csv' } });
  assert.ok(elements.importPreviewText.textContent.includes('unknown Budget Item'), 'Transactions CSV preview should warn on unknown Budget Item');
  assert.ok(elements.importPreviewText.textContent.includes('Unknown Bucket XYZ'));
  elements.importSkipDuplicatesToggle.checked = false;
  await CPL.csv.applyImport('merge');
  const uniqueTxIds = new Set(CPL.state.transactions.map((t) => t.id));
  assert.strictEqual(uniqueTxIds.size, CPL.state.transactions.length, 'All transactions must have unique IDs after CSV merge');

  // 4) JSON merge enforces unique Budget Item names and remaps linked tx/month IDs; null tx entries are ignored
  const foreignJson = JSON.stringify({
    schemaVersion: 2,
    accounts: [],
    categories: [],
    subcategories: [],
    budgets: [
      { id: 'bud_foreign_groc', subcategoryId: sortSub.id, accountId: cAcc1.id, name: 'groceries', allocType: 'fixed', allocCents: 12000 }
    ],
    months: [{ ym: '2026-09', incomeCents: 400000, prevBalancesCents: { bud_foreign_groc: 3300 } }],
    transactions: [
      null,
      { id: 'tx_foreign_1', date: '2026-09-15', type: 'expense', amountCents: 2500, description: 'Merged shop', accountId: cAcc1.id, budgetId: 'bud_foreign_groc' }
    ]
  });
  CPL.csv.handleJsonImportSelected({ target: { files: [{ text: foreignJson }], value: 'merge.json' } });
  await CPL.csv.applyImport('merge');
  const grocMatches = CPL.state.budgets.filter((b) => b.name.trim().toLowerCase() === 'groceries');
  assert.strictEqual(grocMatches.length, 1, 'JSON merge must keep Budget Item names globally unique');
  assert.strictEqual(grocMatches[0].id, fixedBud.id, 'JSON merge must preserve existing canonical Budget Item ID');
  assert.strictEqual(CPL.idx.txById.get('tx_foreign_1').budgetId, fixedBud.id, 'Merged tx must remap to canonical Budget Item ID');
  assert.strictEqual(CPL.idx.monthsByYm.get('2026-09').prevBalancesCents[fixedBud.id], 3300, 'Merged month carryover must remap to canonical Budget Item ID');

  // 5) Collapse All button stays synced with filtered visible categories
  CPL.state.budgetCollapsedCatIds.clear();
  CPL.idx.budgetsById.get(fixedBud.id).highlighted = true;
  CPL.db.rebuildIndexes();
  CPL.state.budgetOnlyHighlighted = true;
  CPL.budget.renderBudgetList();
  const visIds = CPL.budget.getVisibleBudgetGroupIds();
  assert.ok(visIds.length >= 1 && visIds.length < CPL.state.categories.length, 'Expected filtered subset of visible categories');
  visIds.forEach((id) => CPL.state.budgetCollapsedCatIds.add(id));
  CPL.budget.renderBudgetList();
  assert.strictEqual(elements.budgetCollapseAllBtn.textContent, 'Expand all');
  for (const fn of elements.budgetCollapseAllBtn.listeners.click || []) fn({});
  assert.strictEqual(visIds.some((id) => CPL.state.budgetCollapsedCatIds.has(id)), false, 'Clicking Expand all must expand visible filtered categories');
  CPL.state.budgetOnlyHighlighted = false;

  // 6) Default pre-selected account in Add Transaction & Add Budget modals respects Account Sort order
  await CPL.app.setAccountSort('alpha');
  const topAlphaAcc = CPL.db.getOrderedAccounts()[0];
  CPL.app.openTxModal();
  assert.strictEqual(elements.txAccount.value, topAlphaAcc.id, 'New tx modal should default to top account in active sort order');
  CPL.utils.closeDialog(elements.txDialog);
  CPL.budget.openBudgetItemModal({ mode: 'add-item', catId: sortCat.id, subId: sortSub.id });
  assert.strictEqual(elements.budgetItemAccount.value, topAlphaAcc.id, 'New budget modal should default to top account in active sort order');
  CPL.utils.closeDialog(elements.budgetDialog);

  // 7) Memoized getAccountTint, CSS cleanup, a11y attributes & sw.js navigation guard
  assert.strictEqual(CPL.utils.getAccountTint('#2563eb'), CPL.utils.getAccountTint('2563EB'), 'getAccountTint should return memoized object');
  assert.ok(!css.includes('--shadow-sm'), 'Unused --shadow-sm token should be removed from styles.css');
  assert.ok(!css.includes('.manage-item-name'), 'Unused .manage-item-name selector should be removed from styles.css');
  assert.ok(html.includes('id="settingsShowNotesToggle" type="checkbox" aria-label='), 'Settings switches must have aria-label');
  const swSrc = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  assert.ok(swSrc.includes('if (isNav) return caches.match(\'./index.html\')'), 'sw.js must restrict index.html fallback to navigation requests');
  console.log('✓ v2.21.1 review fixes, month-only prev balance, sanitizers, CSV/JSON dedup & a11y passed');

  // 4u. Saving an edited transaction preserves exact scroll position without content-visibility jump
  CPL.utils.closeDialog(elements.manageDialog, { restoreScroll: false });
  CPL.app.switchView('transactions', { resetScroll: true });
  const editTargetTx = CPL.state.transactions[0];
  assert.ok(editTargetTx, 'Expected at least one transaction to edit');

  // Simulate two rendered .tx-date-group blocks above the viewport with tall real heights (245px & 190px)
  const fakeGroup1 = { style: {}, getBoundingClientRect: () => ({ height: 244.4 }) };
  const fakeGroup2 = { style: {}, getBoundingClientRect: () => ({ height: 190 }) };
  const origMainQsa = mainWrap.querySelectorAll;
  mainWrap.querySelectorAll = (sel) => (sel.includes('.tx-date-group') ? [fakeGroup1, fakeGroup2] : []);

  let blurredBeforeClose = false;
  const fakeSaveBtn = { blur() { blurredBeforeClose = true; } };
  elements.txDialog.contains = (el) => el === fakeSaveBtn;

  sandbox.scrollY = 1850;
  CPL.app.openTxModal(editTargetTx);
  assert.strictEqual(bodyEl.style.top, '-1850px');
  sandbox.scrollY = 0; // Browser reports 0 while body is position:fixed
  sandbox.document.activeElement = fakeSaveBtn;
  elements.txDescription.value = 'Edited without scroll jump';
  for (const fn of elements.txForm.listeners.submit || []) {
    await fn({ preventDefault() {} });
  }
  assert.strictEqual(blurredBeforeClose, true, 'Active control inside txDialog should blur before closing');
  assert.strictEqual(fakeGroup1.style.containIntrinsicSize, 'auto 245px', 'Off-screen date group 1 must lock exact measured intrinsic height');
  assert.strictEqual(fakeGroup2.style.containIntrinsicSize, 'auto 190px', 'Off-screen date group 2 must lock exact measured intrinsic height');
  assert.strictEqual(sandbox.scrollY, 1850, 'Saving edited transaction must restore exact scrollY immediately');
  // Simulate a browser focus/keyboard nudge before next frame commits
  sandbox.scrollY = 0;
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(!mainWrap.classList.contains('is-restoring-scroll'), 'is-restoring-scroll should clear after frame');
  assert.strictEqual(sandbox.scrollY, 1850, 'Scroll position must stay locked at 1850 after frame commits');
  mainWrap.querySelectorAll = origMainQsa;
  console.log('✓ Edit Transaction Save scroll stability (intrinsic height lock + rAF confirm) passed');

  // 4v. Budgets tab 3-month spend history collapses to compact grey pill when all 3 months are $0
  CPL.state.budgetMonth = '2026-12';
  CPL.state.settings.currency = '$';
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({
      id: 'tx_spend_non_zero', date: '2026-11-15', type: 'expense', amountCents: 4500,
      description: 'Groceries run', accountId: cAcc1.id, budgetId: fixedBud.id
    })
  ];
  CPL.db.rebuildIndexes();
  CPL.state.settings.budgetViewMode = 'descriptions';
  CPL.budget.renderBudgetList();
  const listHtmlDesc = elements.budgetListContainer.innerHTML;
  // Extract individual row chunks by budget-id
  const grocRowIdx = listHtmlDesc.indexOf(`data-budget-id="${fixedBud.id}"`);
  const pctRowIdx = listHtmlDesc.indexOf(`data-budget-id="${pctBud.id}"`);
  assert.ok(grocRowIdx > -1 && pctRowIdx > -1);
  const sliceBudgetBlock = (src, startIdx) => {
    const next = src.indexOf('<div class="budget-item-block">', startIdx);
    return next === -1 ? src.slice(startIdx) : src.slice(startIdx, next);
  };
  const grocRowHtml = sliceBudgetBlock(listHtmlDesc, grocRowIdx);
  const pctRowHtml = sliceBudgetBlock(listHtmlDesc, pctRowIdx);
  assert.ok(grocRowHtml.includes('spend-month-grid'), 'Budget item with non-zero spend in any of the 3 months must show 3-column grid');
  assert.ok(!grocRowHtml.includes('spend-zero-pill'), 'Budget item with non-zero spend must not show zero-spend pill');
  assert.ok(pctRowHtml.includes('<span class="spend-zero-pill tabular">$0 last 2 months &amp; this month</span>'), 'All-$0 budget item must show compact grey pill');
  assert.ok(!pctRowHtml.includes('spend-month-grid'), 'All-$0 budget item must not show 3-column grid');

  // Also check Details mode & Minimal/Standard modes hide it cleanly
  CPL.state.settings.budgetViewMode = 'details';
  CPL.budget.renderBudgetList();
  assert.ok(elements.budgetListContainer.innerHTML.includes('$0 last 2 months &amp; this month'), 'Details mode must also show zero-spend pill for all-$0 items');
  CPL.state.settings.budgetViewMode = 'standard';
  CPL.budget.renderBudgetList();
  assert.ok(!elements.budgetListContainer.innerHTML.includes('spend-zero-pill'), 'Standard mode must not show zero-spend pill');
  console.log('✓ Budgets tab zero-spend compact grey pill passed');

  // 4w. Multi-select Category/Sub-category pills, searchable multi-select Budget Item filter & bolder vendor circles
  const mfCatA = CPL.db.sanitizeCategory({ id: 'cat_mf_a', name: 'Food & Dining', sortOrder: 0 });
  const mfCatB = CPL.db.sanitizeCategory({ id: 'cat_mf_b', name: 'Transport', sortOrder: 1 });
  const mfSubA1 = CPL.db.sanitizeSubcategory({ id: 'sub_mf_a1', categoryId: mfCatA.id, name: 'Groceries', sortOrder: 0 });
  const mfSubA2 = CPL.db.sanitizeSubcategory({ id: 'sub_mf_a2', categoryId: mfCatA.id, name: 'Restaurants', sortOrder: 1 });
  const mfSubB1 = CPL.db.sanitizeSubcategory({ id: 'sub_mf_b1', categoryId: mfCatB.id, name: 'Vehicle', sortOrder: 0 });
  const mfBudA1 = CPL.db.sanitizeBudget({ id: 'bud_mf_a1', subcategoryId: mfSubA1.id, accountId: cAcc1.id, name: 'Supermarket', allocCents: 40000, sortOrder: 0 });
  const mfBudA2 = CPL.db.sanitizeBudget({ id: 'bud_mf_a2', subcategoryId: mfSubA2.id, accountId: cAcc1.id, name: 'Takeaway', allocCents: 15000, sortOrder: 1 });
  const mfBudB1 = CPL.db.sanitizeBudget({ id: 'bud_mf_b1', subcategoryId: mfSubB1.id, accountId: cAcc2.id, name: 'Fuel & Tolls', allocCents: 20000, sortOrder: 0 });
  CPL.state.categories = [mfCatA, mfCatB];
  CPL.state.subcategories = [mfSubA1, mfSubA2, mfSubB1];
  CPL.state.budgets = [mfBudA1, mfBudA2, mfBudB1];
  CPL.state.transactions = [
    CPL.db.sanitizeTransaction({ id: 'tx_mf_a1', date: '2026-12-10', type: 'expense', amountCents: 6000, description: 'Woolies', accountId: cAcc1.id, categoryId: mfCatA.id, subcategoryId: mfSubA1.id, budgetId: mfBudA1.id }),
    CPL.db.sanitizeTransaction({ id: 'tx_mf_a2', date: '2026-12-11', type: 'expense', amountCents: 2500, description: 'Thai', accountId: cAcc1.id, categoryId: mfCatA.id, subcategoryId: mfSubA2.id, budgetId: mfBudA2.id }),
    CPL.db.sanitizeTransaction({ id: 'tx_mf_b1', date: '2026-12-12', type: 'expense', amountCents: 8000, description: 'Petrol', accountId: cAcc2.id, categoryId: mfCatB.id, subcategoryId: mfSubB1.id, budgetId: mfBudB1.id })
  ];
  CPL.db.rebuildIndexes();
  CPL.app.switchView('transactions', { resetScroll: true });
  for (const fn of elements.clearFiltersBtn.listeners.click || []) fn({});
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 3);

  // Click multi-select Category pills: Food & Dining -> narrows list & sub-category pills
  const clickFilterPill = (el, attrName, attrKey, val) => {
    const target = { dataset: { [attrKey]: val }, closest: (sel) => (sel === `button[${attrName}]` ? target : null) };
    for (const fn of el.listeners.click || []) fn({ target });
  };
  clickFilterPill(elements.filterCategoryPills, 'data-filter-category-id', 'filterCategoryId', mfCatA.id);
  assert.deepStrictEqual([...CPL.state.filters.categoryIds], [mfCatA.id]);
  assert.deepStrictEqual(Array.from(CPL.app.getFilteredTransactions(), (t) => t.id).sort(), ['tx_mf_a1', 'tx_mf_a2']);
  assert.ok(elements.filterSubcategoryPills.innerHTML.includes('Groceries'));
  assert.ok(!elements.filterSubcategoryPills.innerHTML.includes('Vehicle'), 'Sub-category pills should scope to selected category');

  // Add second Category pill -> matches BOTH categories and reveals Vehicle sub-category with category prefix
  clickFilterPill(elements.filterCategoryPills, 'data-filter-category-id', 'filterCategoryId', mfCatB.id);
  assert.deepStrictEqual([...CPL.state.filters.categoryIds], [mfCatA.id, mfCatB.id]);
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 3);
  assert.ok(elements.filterSubcategoryPills.innerHTML.includes('Transport › Vehicle'));
  assert.ok(elements.activeFilterChips.innerHTML.includes(`data-filter-id="${mfCatA.id}"`));
  assert.ok(elements.activeFilterChips.innerHTML.includes(`data-filter-id="${mfCatB.id}"`));

  // Hierarchical narrowing: Category Food + Sub Groceries narrows Food to Groceries while keeping Transport intact
  clickFilterPill(elements.filterSubcategoryPills, 'data-filter-subcategory-id', 'filterSubcategoryId', mfSubA1.id);
  assert.deepStrictEqual(Array.from(CPL.app.getFilteredTransactions(), (t) => t.id).sort(), ['tx_mf_a1', 'tx_mf_b1']);

  // Dismiss only Transport chip from #activeFilterChips -> leaves Food narrowed to Groceries (tx_mf_a1 only)
  const dismissChip = (key, filterId) => {
    const target = { dataset: { clearFilter: key, filterId }, closest: (sel) => (sel === 'button[data-clear-filter]' ? target : null) };
    for (const fn of elements.activeFilterChips.listeners.click || []) fn({ target });
  };
  dismissChip('categoryId', mfCatB.id);
  assert.deepStrictEqual([...CPL.state.filters.categoryIds], [mfCatA.id]);
  assert.deepStrictEqual(Array.from(CPL.app.getFilteredTransactions(), (t) => t.id), ['tx_mf_a1']);

  // Cross-branch union: Food category + Fuel & Tolls budget item (inside Transport) -> matches Food OR Fuel & Tolls
  clickFilterPill(elements.filterSubcategoryPills, 'data-filter-subcategory-id', 'filterSubcategoryId', '');
  assert.deepStrictEqual([...CPL.state.filters.subcategoryIds], []);

  // Searchable multi-select Budget Item filter combobox: type "fuel" -> Enter adds Fuel & Tolls
  elements.filterBudgetItemSearch.value = 'fuel';
  for (const fn of elements.filterBudgetItemSearch.listeners.input || []) fn({ target: elements.filterBudgetItemSearch });
  assert.strictEqual(elements.filterBudgetItemMenu.hidden, false, 'Typing in filter budget search must open combobox menu');
  assert.ok(elements.filterBudgetItemMenu.innerHTML.includes('Fuel &amp; Tolls'));
  assert.ok(!elements.filterBudgetItemMenu.innerHTML.includes('Supermarket'));

  let filterEnterPrevented = false;
  for (const fn of elements.filterBudgetItemSearch.listeners.keydown || []) {
    fn({ key: 'Enter', preventDefault() { filterEnterPrevented = true; }, stopPropagation() {} });
  }
  assert.strictEqual(filterEnterPrevented, true);
  assert.deepStrictEqual([...CPL.state.filters.budgetIds], [mfBudB1.id]);
  assert.strictEqual(elements.filterBudgetItemSearch.value, '', 'Selecting a filter budget item clears search input for quick multi-select');
  assert.strictEqual(elements.filterBudgetItemMenu.hidden, false, 'Filter budget menu stays open for selecting multiple items');
  assert.ok(elements.filterBudgetItemMenu.innerHTML.includes('budget-combo-option-check'), 'Selected item shows checkmark inside menu');
  assert.strictEqual(elements.filterBudgetSelectedPills.hidden, false);
  assert.ok(elements.filterBudgetSelectedPills.innerHTML.includes('Fuel &amp; Tolls'));
  // Food category + Fuel & Tolls budget item -> all 3 transactions match (Food OR Fuel & Tolls)
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 3);

  // Clear Category filter so only Budget Item filter applies, then add Supermarket via click
  dismissChip('categoryId', mfCatA.id);
  assert.deepStrictEqual(Array.from(CPL.app.getFilteredTransactions(), (t) => t.id), ['tx_mf_b1']);

  elements.filterBudgetItemSearch.value = 'super';
  for (const fn of elements.filterBudgetItemSearch.listeners.input || []) fn({ target: elements.filterBudgetItemSearch });
  assert.ok(elements.filterBudgetItemMenu.innerHTML.includes('Supermarket'));
  const fOptTarget = { dataset: { budgetId: mfBudA1.id }, closest: (sel) => (sel === 'button[data-budget-id]' ? fOptTarget : null) };
  for (const fn of elements.filterBudgetItemMenu.listeners.click || []) fn({ target: fOptTarget });
  assert.deepStrictEqual([...CPL.state.filters.budgetIds], [mfBudB1.id, mfBudA1.id]);
  assert.deepStrictEqual(Array.from(CPL.app.getFilteredTransactions(), (t) => t.id).sort(), ['tx_mf_a1', 'tx_mf_b1']);
  assert.ok(elements.activeFilterChips.innerHTML.includes('Budget: Supermarket'));
  assert.ok(elements.activeFilterChips.innerHTML.includes('Budget: Fuel &amp; Tolls'));

  // Dismiss Supermarket via active filter chip -> leaves only Fuel & Tolls
  dismissChip('budgetId', mfBudA1.id);
  assert.deepStrictEqual([...CPL.state.filters.budgetIds], [mfBudB1.id]);
  assert.deepStrictEqual(Array.from(CPL.app.getFilteredTransactions(), (t) => t.id), ['tx_mf_b1']);

  // Escape closes filter budget menu; Clear button clears remaining selected budget item
  for (const fn of elements.filterBudgetItemSearch.listeners.keydown || []) {
    fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  }
  assert.strictEqual(elements.filterBudgetItemMenu.hidden, true);
  for (const fn of elements.filterBudgetItemClearBtn.listeners.click || []) fn({});
  assert.deepStrictEqual([...CPL.state.filters.budgetIds], []);
  assert.strictEqual(elements.filterBudgetSelectedPills.hidden, true);
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 3);

  // jumpToBucketTransactions populates budgetIds array cleanly for edit-item
  CPL.state.budgetMonth = '2026-12';
  CPL.state.budgetEdit = { mode: 'edit-item', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA1.id };
  CPL.budget.jumpToBucketTransactions();
  assert.deepStrictEqual([...CPL.state.filters.budgetIds], [mfBudA1.id]);
  assert.deepStrictEqual([...CPL.state.filters.categoryIds], []);
  assert.deepStrictEqual([...CPL.state.filters.subcategoryIds], []);
  assert.deepStrictEqual(Array.from(CPL.app.getFilteredTransactions(), (t) => t.id), ['tx_mf_a1']);

  // Vendor circle CSS has thicker border and bigger bold letter
  const avatarCss = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const avatarBlock = avatarCss.slice(avatarCss.indexOf('.tx-avatar {'), avatarCss.indexOf('}', avatarCss.indexOf('.tx-avatar {')) + 1);
  assert.ok(avatarBlock.includes('border: 2.25px solid #000000'), 'Vendor circle must have thicker 2.25px border');
  assert.ok(avatarBlock.includes('font-size: 1rem'), 'Vendor circle must have bigger 1rem letter');
  assert.ok(avatarBlock.includes('font-weight: 800'), 'Vendor circle must have extra-bold 800 letter');
  assert.ok(avatarCss.includes('.tx-list.density-compact .tx-avatar { width: 26px; height: 26px; border-width: 2px; font-size: 0.86rem; }'), 'Compact vendor circle must scale border & letter cleanly');
  console.log('✓ Multi-select Category/Sub-category/Budget Item autofill filters & bolder vendor circle passed');

  // 4x. Budget item spent history = net for the month (expenses minus income), still excluding transfer-only
  CPL.state.budgetMonth = '2026-12';
  CPL.state.settings.currency = '$';
  CPL.state.settings.budgetViewMode = 'descriptions';
  // mfBudA1 has allocCents = 40000 ($400/mo), mfBudA2 has allocCents = 15000 ($150/mo)
  CPL.state.transactions = [
    // Dec (m0): $450 expense - $100 non-transfer refund = $350 net spent (88%, NOT over $400 budget);
    // plus $200 transfer-only income & $200 transfer-only expense which must both be ignored!
    CPL.db.sanitizeTransaction({ id: 'tx_net_1', date: '2026-12-05', type: 'expense', amountCents: 45000, description: 'Big shop', accountId: cAcc1.id, budgetId: mfBudA1.id, transferOnly: false }),
    CPL.db.sanitizeTransaction({ id: 'tx_net_2', date: '2026-12-08', type: 'income', amountCents: 10000, description: 'Split refund', accountId: cAcc1.id, budgetId: mfBudA1.id, transferOnly: false }),
    CPL.db.sanitizeTransaction({ id: 'tx_net_3', date: '2026-12-10', type: 'income', amountCents: 20000, description: 'Transfer in', accountId: cAcc1.id, budgetId: mfBudA1.id, transferOnly: true }),
    CPL.db.sanitizeTransaction({ id: 'tx_net_4', date: '2026-12-11', type: 'expense', amountCents: 20000, description: 'Transfer out', accountId: cAcc1.id, budgetId: mfBudA1.id, transferOnly: true }),
    // Nov (m1): $20 expense - $50 refund = -$30 net spent (-8%, bar width 0%, NOT over budget)
    CPL.db.sanitizeTransaction({ id: 'tx_net_5', date: '2026-11-12', type: 'expense', amountCents: 2000, description: 'Snacks', accountId: cAcc1.id, budgetId: mfBudA1.id, transferOnly: false }),
    CPL.db.sanitizeTransaction({ id: 'tx_net_6', date: '2026-11-15', type: 'income', amountCents: 5000, description: 'Rebate', accountId: cAcc1.id, budgetId: mfBudA1.id, transferOnly: false }),
    // mfBudA2 Dec: $50 expense - $50 full refund = $0 net across all 3 months -> collapses to $0 pill
    CPL.db.sanitizeTransaction({ id: 'tx_net_7', date: '2026-12-03', type: 'expense', amountCents: 5000, description: 'Order', accountId: cAcc1.id, budgetId: mfBudA2.id, transferOnly: false }),
    CPL.db.sanitizeTransaction({ id: 'tx_net_8', date: '2026-12-04', type: 'income', amountCents: 5000, description: 'Full refund', accountId: cAcc1.id, budgetId: mfBudA2.id, transferOnly: false })
  ];
  CPL.db.rebuildIndexes();
  const netSnap = CPL.budget.computeBudgetSnapshot('2026-12');
  const netB1 = netSnap.bucketsById.get(mfBudA1.id);
  const netB2 = netSnap.bucketsById.get(mfBudA2.id);

  assert.strictEqual(netB1.spendHistory[0].spentCents, 0, 'Oct net spent should be 0');
  assert.strictEqual(netB1.spendHistory[1].spentCents, -3000, 'Nov net spent should be -$30 (2000 - 5000)');
  assert.strictEqual(netB1.spendHistory[1].pct, -7, 'Nov net pct should be -7%');
  assert.strictEqual(netB1.spendHistory[1].overBudget, false, 'Negative net spend must not be overBudget');
  assert.strictEqual(netB1.spendHistory[2].spentCents, 35000, 'Dec net spent should be $350 (45000 - 10000, ignoring transferOnly)');
  assert.strictEqual(netB1.spendHistory[2].pct, 88, 'Dec net pct should be 88%');
  assert.strictEqual(netB1.spendHistory[2].overBudget, false, 'Dec net spent $350 <= $400 budget so not overBudget');
  assert.strictEqual(netB2.spendHistory[2].spentCents, 0, 'Fully refunded month nets to $0');

  CPL.budget.renderBudgetList();
  const netHtml = elements.budgetListContainer.innerHTML;
  const b1Idx = netHtml.indexOf(`data-budget-id="${mfBudA1.id}"`);
  const b2Idx = netHtml.indexOf(`data-budget-id="${mfBudA2.id}"`);
  const b1Row = sliceBudgetBlock(netHtml, b1Idx);
  const b2Row = sliceBudgetBlock(netHtml, b2Idx);
  assert.ok(b1Row.includes('-$30.00'), 'Negative net month should display -$30.00');
  assert.ok(b1Row.includes('<span class="spend-month-pct">-7%</span>'), 'Negative net month should display -7% without parentheses');
  assert.ok(b1Row.includes('style="width:0%"'), 'Negative net month mini bar must clamp to 0% width');
  assert.ok(b1Row.includes('$350.00'), 'Dec net spent should display $350.00');
  assert.ok(b2Row.includes('spend-zero-pill'), 'Budget item whose net spend is $0 across all 3 months should show zero-spend pill');
  console.log('✓ Budget item net spent (expenses + income, excl. transfers) passed');

  // 4y. Level-4 Sub-budget items (per-parent uniqueness, date-only goals, direct/total spent split, tx tagging, filters, bulk edit, CSV/JSON/Raw)
  CPL.state.subbudgets = [];
  CPL.state.budgetCollapsedSubBudgetIds.clear();
  CPL.state.budgetOnlyHighlighted = false;
  CPL.state.budgetHideZero = false;
  CPL.state.settings.budgetSort = 'manual';
  CPL.state.settings.budgetViewMode = 'descriptions';
  CPL.state.budgetMonth = '2026-12';
  mfBudA1.highlighted = false;
  mfBudA2.highlighted = false;
  mfBudB1.highlighted = false;
  CPL.db.rebuildIndexes();

  // 1) Create sub-budgets via modal + verify per-parent uniqueness (duplicate within same parent rejected; same name under different parent allowed)
  CPL.budget.openBudgetItemModal({ mode: 'add-subbudget', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA1.id });
  assert.strictEqual(elements.subBudgetFields.hidden, false, 'Sub-budget fields must be visible in add-subbudget mode');
  assert.strictEqual(elements.budgetAllocFields.hidden, true, 'Budget item allocation/account fields must be hidden in add-subbudget mode');
  elements.budgetItemName.value = 'Registration';
  elements.budgetItemDesc.value = 'Annual vehicle rego';
  elements.subBudgetGoalDate.value = '2027-01-15';
  elements.subBudgetHighlighted.checked = true;
  CPL.budget.updateSubBudgetPreview();
  assert.ok(elements.subBudgetGoalPreview.innerHTML.includes('Dec 2026 1 → Jan 2027 1') && elements.subBudgetGoalPreview.innerHTML.includes('Next mo'), 'Sub-budget date-only goal preview should calculate target month from start of month');
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  const sbRego = CPL.db.getSubBudgetByName(mfBudA1.id, 'Registration');
  assert.ok(sbRego && sbRego.id.startsWith('sbud_'), 'Sub-budget should be created with sbud_ prefix');
  assert.strictEqual(sbRego.goalDate, '2027-01-15');
  assert.strictEqual(sbRego.highlighted, true);

  // Add second sub-budget under mfBudA1
  CPL.budget.openBudgetItemModal({ mode: 'add-subbudget', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA1.id });
  elements.budgetItemName.value = 'Annual Fee';
  elements.budgetItemDesc.value = '';
  elements.subBudgetGoalDate.value = '';
  elements.subBudgetHighlighted.checked = false;
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  const sbFee1 = CPL.db.getSubBudgetByName(mfBudA1.id, 'Annual Fee');
  assert.ok(sbFee1);

  // Reject duplicate name within the same parent (case-insensitive)
  const sbCountBeforeDup = CPL.state.subbudgets.length;
  CPL.budget.openBudgetItemModal({ mode: 'add-subbudget', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA1.id });
  elements.budgetItemName.value = 'registration';
  makeEl('toast').textContent = '';
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  assert.strictEqual(CPL.state.subbudgets.length, sbCountBeforeDup, 'Duplicate sub-budget name under same parent must be blocked');
  assert.ok(makeEl('toast').textContent.includes('already exists'), 'Toast must explain per-parent uniqueness');
  CPL.utils.closeDialog(elements.budgetDialog);

  // Allow same name 'Annual Fee' under a DIFFERENT parent Budget Item (mfBudA2)
  CPL.budget.openBudgetItemModal({ mode: 'add-subbudget', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA2.id });
  elements.budgetItemName.value = 'Annual Fee';
  elements.subBudgetGoalDate.value = '';
  elements.subBudgetHighlighted.checked = false;
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  const sbFee2 = CPL.db.getSubBudgetByName(mfBudA2.id, 'Annual Fee');
  assert.ok(sbFee2 && sbFee2.id !== sbFee1.id, 'Same sub-budget name under a different Budget Item must be allowed');

  // 2) Direct vs sub-budget vs combined Total net spend + transfer-only exclusion + date-only goal
  CPL.state.transactions = [
    // Direct on mfBudA1 in Dec: $120 expense
    CPL.db.sanitizeTransaction({ id: 'tx_sb_dir', date: '2026-12-02', type: 'expense', amountCents: 12000, description: 'Weekly groceries', accountId: cAcc1.id, categoryId: mfCatA.id, subcategoryId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: '' }),
    // On sbRego in Dec: $250 expense - $50 refund = $200 net; plus $90 transferOnly ignored
    CPL.db.sanitizeTransaction({ id: 'tx_sb_rego1', date: '2026-12-06', type: 'expense', amountCents: 25000, description: 'VicRoads rego', accountId: cAcc1.id, categoryId: mfCatA.id, subcategoryId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: sbRego.id }),
    CPL.db.sanitizeTransaction({ id: 'tx_sb_rego2', date: '2026-12-07', type: 'income', amountCents: 5000, description: 'Rego rebate', accountId: cAcc1.id, categoryId: mfCatA.id, subcategoryId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: sbRego.id }),
    CPL.db.sanitizeTransaction({ id: 'tx_sb_rego_xfer', date: '2026-12-08', type: 'expense', amountCents: 9000, description: 'Internal transfer', accountId: cAcc1.id, categoryId: mfCatA.id, subcategoryId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: sbRego.id, transferOnly: true }),
    // On sbFee1 in Dec: $30 expense
    CPL.db.sanitizeTransaction({ id: 'tx_sb_fee1', date: '2026-12-10', type: 'expense', amountCents: 3000, description: 'Membership renewal', accountId: cAcc1.id, categoryId: mfCatA.id, subcategoryId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: sbFee1.id })
  ];
  CPL.db.rebuildIndexes();

  const sbSnap = CPL.budget.computeBudgetSnapshot('2026-12');
  const sbParent = sbSnap.bucketsById.get(mfBudA1.id);
  const sbRegoSnap = sbSnap.subBudgetsById.get(sbRego.id);
  const sbFee1Snap = sbSnap.subBudgetsById.get(sbFee1.id);

  // Total Dec = $120 direct + $200 rego + $30 fee = $350 (88% of $400)
  assert.strictEqual(sbParent.spendHistory[2].spentCents, 35000, 'Parent total Dec spent must combine direct + all sub-budgets (excl. transfers)');
  assert.strictEqual(sbParent.spendHistory[2].pct, 88);
  assert.strictEqual(sbParent.directSpendHistory[2].spentCents, 12000, 'Parent direct Dec spent must exclude sub-budget transactions');
  assert.strictEqual(sbParent.subBudgetsCombinedSpendHistory[2].spentCents, 23000, 'Sub-budgets combined Dec spent must sum all child sub-budgets');
  assert.strictEqual(sbRegoSnap.spendHistory[2].spentCents, 20000, 'Registration sub-budget Dec net spent should be $200');
  assert.strictEqual(sbFee1Snap.spendHistory[2].spentCents, 3000, 'Annual Fee sub-budget Dec net spent should be $30');
  assert.ok(sbRegoSnap.goal && sbRegoSnap.goal.monthDiff === 1 && sbRegoSnap.goal.urgency === 'next' && !sbRegoSnap.goal.hasAmount, 'Sub-budget date-only goal should track urgency without amount');

  // Desc view: renders both Total (incl. sub-budgets) and Direct (budget item only) + indented sub-budget rows
  CPL.state.settings.budgetViewMode = 'descriptions';
  CPL.budget.renderBudgetList(sbSnap);
  const descSbHtml = elements.budgetListContainer.innerHTML;
  assert.ok(descSbHtml.includes('Total (incl. sub-budgets)'), 'Desc view must label combined total spend when sub-budgets exist');
  assert.ok(descSbHtml.includes('Direct (budget item only)'), 'Desc view must show separate Direct spend when parent has direct transactions');
  assert.ok(descSbHtml.includes(`data-subbudget-id="${sbRego.id}"`), 'Desc view must render indented sub-budget row');
  assert.ok(descSbHtml.includes('Annual vehicle rego'), 'Desc view must display sub-budget description');
  assert.ok(descSbHtml.includes('$200.00'), 'Desc view must show sub-budget 3-month net spent');

  // Standard view: shows compact 1-line sub-budget rows with goal date pill (no this mo spend); collapse toggle hides them and shows summary pill
  CPL.state.settings.budgetViewMode = 'standard';
  CPL.budget.renderBudgetList(sbSnap);
  const stdSbHtml = elements.budgetListContainer.innerHTML;
  assert.ok(stdSbHtml.includes(`data-subbudget-id="${sbRego.id}"`), 'Standard view must show sub-budgets expanded by default');
  assert.ok(!stdSbHtml.includes('subbudget-row-spent') && !stdSbHtml.includes('this mo'), 'Standard view must omit sub-budget this-month spend block');
  assert.ok(stdSbHtml.includes('budget-goal-pill'), 'Standard view must keep sub-budget goal date pill');

  // Toggle collapse on mfBudA1
  const toggleBtnTarget = {
    dataset: { budgetAction: 'toggle-subbudgets', budgetId: mfBudA1.id },
    closest: (sel) => (sel === '[data-budget-action]' ? toggleBtnTarget : null)
  };
  for (const fn of elements.budgetListContainer.listeners.click || []) fn({ target: toggleBtnTarget });
  assert.strictEqual(CPL.state.budgetCollapsedSubBudgetIds.has(mfBudA1.id), true, 'Clicking toggle-subbudgets collapses child rows');
  const collapsedHtml = elements.budgetListContainer.innerHTML;
  assert.ok(!collapsedHtml.includes(`data-subbudget-id="${sbRego.id}"`), 'Collapsed parent must hide child sub-budget rows');
  assert.ok(collapsedHtml.includes('2 sub-budgets'), 'Collapsed parent must show count summary pill');
  // Toggle again to re-expand
  for (const fn of elements.budgetListContainer.listeners.click || []) fn({ target: toggleBtnTarget });
  assert.strictEqual(CPL.state.budgetCollapsedSubBudgetIds.has(mfBudA1.id), false);

  // Minimal view: hides child rows and shows compact summary pill + soonest due date
  CPL.state.settings.budgetViewMode = 'minimal';
  CPL.budget.renderBudgetList(sbSnap);
  const minSbHtml = elements.budgetListContainer.innerHTML;
  assert.ok(!minSbHtml.includes(`data-subbudget-id="${sbRego.id}"`), 'Minimal view must hide expanded sub-budget rows');
  assert.ok(minSbHtml.includes('2 sub-budgets'), 'Minimal view must show sub-budget count pill on parent');

  // 3) Highlight filter includes parent when only a child sub-budget is highlighted, and Amount sort orders sub-budgets by this month's spent
  CPL.state.settings.budgetViewMode = 'standard';
  CPL.state.budgetOnlyHighlighted = true;
  CPL.budget.renderBudgetList(sbSnap);
  const hlHtml = elements.budgetListContainer.innerHTML;
  assert.ok(hlHtml.includes(`data-budget-id="${mfBudA1.id}"`), 'Highlighted filter must include parent with highlighted sub-budget');
  assert.ok(hlHtml.includes(`data-subbudget-id="${sbRego.id}"`), 'Highlighted filter must show highlighted sub-budget');
  assert.ok(!hlHtml.includes(`data-subbudget-id="${sbFee1.id}"`), 'Highlighted filter must hide non-highlighted sibling when parent is not highlighted');
  CPL.state.budgetOnlyHighlighted = false;

  CPL.state.settings.budgetSort = 'amount';
  // Swap sortOrder so sbFee1 would be first manually, then verify Amount sort puts sbRego ($200) before sbFee1 ($30)
  sbFee1.sortOrder = 0;
  sbRego.sortOrder = 1;
  CPL.db.rebuildIndexes();
  CPL.budget.renderBudgetList();
  const amtSortHtml = elements.budgetListContainer.innerHTML;
  assert.ok(
    amtSortHtml.indexOf(`data-subbudget-id="${sbRego.id}"`) < amtSortHtml.indexOf(`data-subbudget-id="${sbFee1.id}"`),
    'Amount sort must place higher-spent sub-budget ($200) before lower-spent ($30)'
  );
  CPL.state.settings.budgetSort = 'manual';

  // 4) Transactions modal: searching a sub-budget auto-fills Category, Sub-category, Budget Item & Sub-budget, and Description autofill prioritizes sub-budget descriptions
  CPL.app.openTxModal(null);
  elements.txBudgetItemSearch.value = 'regis';
  for (const fn of elements.txBudgetItemSearch.listeners.input || []) fn({ target: elements.txBudgetItemSearch });
  assert.ok(elements.txBudgetItemMenu.innerHTML.includes(`data-subbudget-id="${sbRego.id}"`), 'Tx budget combobox must surface matching sub-budget');
  for (const fn of elements.txBudgetItemSearch.listeners.keydown || []) {
    fn({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  }
  assert.strictEqual(elements.txBudgetItem.value, mfBudA1.id, 'Selecting sub-budget must set parent Budget Item');
  assert.strictEqual(elements.txSubBudgetItem.value, sbRego.id, 'Selecting sub-budget must set #txSubBudgetItem');
  assert.strictEqual(elements.txSubBudgetField.hidden, false, 'Sub-budget dropdown field must be visible when parent has sub-budgets');
  assert.strictEqual(elements.txCategory.value, mfCatA.id);
  assert.strictEqual(elements.txSubcategory.value, mfSubA1.id);

  // Description autofill prioritizes sbRego descriptions before direct/sibling descriptions
  const regoDescSug = CPL.app.getTxDescSuggestions(mfBudA1.id, '', sbRego.id);
  assert.ok(regoDescSug.length >= 2);
  assert.ok(
    ['VicRoads rego', 'Rego rebate', 'Internal transfer'].includes(regoDescSug[0].text),
    'Description autofill must rank descriptions from the selected sub-budget ahead of parent/sibling descriptions'
  );
  CPL.utils.closeDialog(elements.txDialog);

  // Transaction list display: Budget Item › Sub-budget when Full path OFF, full 4-level path when ON
  CPL.state.filters.categoryIds = [];
  CPL.state.filters.subcategoryIds = [];
  CPL.state.filters.budgetIds = [];
  CPL.state.filters.subBudgetIds = [];
  CPL.state.filters.accountIds = [];
  CPL.state.filters.query = '';
  CPL.state.settings.txShowFullCategory = false;
  CPL.app.switchView('transactions');
  const shortTxHtml = elements.txListContainer.innerHTML;
  assert.ok(
    shortTxHtml.includes('title="Food &amp; Dining › Groceries › Supermarket › Registration"') &&
    shortTxHtml.includes('<span class="tx-cat-parent">Supermarket<span class="tx-cat-sep" aria-hidden="true">›</span></span><span class="tx-cat-leaf">Registration</span>'),
    'Short path must show Budget Item › Sub-budget with full 4-level tooltip'
  );
  CPL.state.settings.txShowFullCategory = true;
  CPL.app.switchView('transactions');
  const fullTxHtml = elements.txListContainer.innerHTML;
  assert.ok(
    fullTxHtml.includes('Food &amp; Dining<span class="tx-cat-sep" aria-hidden="true">›</span>Groceries<span class="tx-cat-sep" aria-hidden="true">›</span>Supermarket<span class="tx-cat-sep" aria-hidden="true">›</span></span><span class="tx-cat-leaf">Registration</span>'),
    'Full path must show all 4 levels'
  );
  CPL.state.settings.txShowFullCategory = false;

  // 5) Hierarchical sub-budget filter in #filterBudgetCombo, chips, search & jumpToBucketTransactions
  elements.filterBudgetItemSearch.value = 'regis';
  for (const fn of elements.filterBudgetItemSearch.listeners.input || []) fn({ target: elements.filterBudgetItemSearch });
  assert.ok(elements.filterBudgetItemMenu.innerHTML.includes(`data-subbudget-id="${sbRego.id}"`));
  // First select parent Budget Item -> matches all 5 txns under mfBudA1
  CPL.state.filters.budgetIds = [mfBudA1.id];
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 5);
  // Now narrow by clicking sbRego in filter menu -> matches only the 3 txns tagged to sbRego!
  const fSubTarget = {
    dataset: { itemKind: 'subbudget', subbudgetId: sbRego.id, budgetId: mfBudA1.id },
    closest: (sel) => (sel === 'button[data-budget-id]' ? fSubTarget : null)
  };
  for (const fn of elements.filterBudgetItemMenu.listeners.click || []) fn({ target: fSubTarget });
  assert.deepStrictEqual([...CPL.state.filters.subBudgetIds], [sbRego.id]);
  assert.deepStrictEqual(
    Array.from(CPL.app.getFilteredTransactions(), (t) => t.id).sort(),
    ['tx_sb_rego1', 'tx_sb_rego2', 'tx_sb_rego_xfer'],
    'Selecting a sub-budget alongside its parent Budget Item must narrow to that sub-budget'
  );
  assert.ok(elements.activeFilterChips.innerHTML.includes('Sub-budget: Supermarket › Registration'));
  // Dismissing the sub-budget chip restores all 5 parent Budget Item transactions
  dismissChip('subBudgetId', sbRego.id);
  assert.deepStrictEqual([...CPL.state.filters.subBudgetIds], []);
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 5);

  // Free-text search matches sub-budget name
  CPL.state.filters.budgetIds = [];
  CPL.state.filters.query = 'registration';
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 3, 'Search query must match sub-budget item names');
  CPL.state.filters.query = '';

  // jumpToBucketTransactions in edit-subbudget mode filters to subBudgetIds: [sbRego.id]
  CPL.state.budgetEdit = { mode: 'edit-subbudget', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: sbRego.id };
  CPL.budget.jumpToBucketTransactions();
  assert.deepStrictEqual([...CPL.state.filters.subBudgetIds], [sbRego.id]);
  assert.strictEqual(CPL.app.getFilteredTransactions().length, 3);
  CPL.state.filters.subBudgetIds = [];

  // 6) Bulk Edit searchable #bulkBudgetCombo assigns Budget Item + Sub-budget & auto-fills Category/Sub-category
  CPL.state.selectedIds = new Set(['tx_sb_dir']);
  for (const fn of elements.bulkEditBtn.listeners.click || []) fn({});
  assert.strictEqual(elements.bulkBudgetAction.value, '__keep__');
  const bulkOptBtn = {
    dataset: { budgetId: mfBudA1.id, subbudgetId: sbFee1.id },
    closest: (sel) => (sel === 'button[data-budget-id]' ? bulkOptBtn : null)
  };
  for (const fn of elements.bulkBudgetItemMenu.listeners.click || []) fn({ target: bulkOptBtn });
  assert.strictEqual(elements.bulkBudgetAction.value, '__set__');
  assert.strictEqual(elements.bulkBudgetItem.value, mfBudA1.id);
  assert.strictEqual(elements.bulkSubBudgetItem.value, sbFee1.id);
  await (elements.bulkEditForm.listeners.submit[0])({ preventDefault() {} });
  assert.strictEqual(CPL.idx.txById.get('tx_sb_dir').subBudgetId, sbFee1.id, 'Bulk edit must assign selected subBudgetId');
  assert.strictEqual(CPL.idx.txById.get('tx_sb_dir').budgetId, mfBudA1.id, 'Bulk edit must assign parent budgetId');
  assert.strictEqual(CPL.idx.txById.get('tx_sb_dir').subcategoryId, mfSubA1.id, 'Bulk edit must auto-fill subcategoryId');
  assert.strictEqual(CPL.idx.txById.get('tx_sb_dir').categoryId, mfCatA.id, 'Bulk edit must auto-fill categoryId');

  // 7) Moving a sub-budget to another Budget Item updates linked txns' budgetId/subcategoryId/categoryId; deleting clears only subBudgetId
  CPL.budget.openBudgetItemModal({ mode: 'edit-subbudget', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: sbRego.id });
  elements.subBudgetParentBudget.value = mfBudB1.id; // Move from Food & Dining > Groceries > Supermarket to Transport > Vehicle > Fuel & Tolls
  await CPL.budget.handleBudgetItemSave({ preventDefault() {} });
  assert.strictEqual(CPL.idx.subBudgetsById.get(sbRego.id).budgetId, mfBudB1.id, 'Moved sub-budget must point to new parent Budget Item');
  const movedRegoTx = CPL.idx.txById.get('tx_sb_rego1');
  assert.strictEqual(movedRegoTx.budgetId, mfBudB1.id, 'Moving sub-budget must update tagged tx budgetId');
  assert.strictEqual(movedRegoTx.subcategoryId, mfSubB1.id, 'Moving sub-budget must update tagged tx subcategoryId');
  assert.strictEqual(movedRegoTx.categoryId, mfCatB.id, 'Moving sub-budget must update tagged tx categoryId');

  // Delete sbFee1 (two-step confirm) -> detaches subBudgetId on tx_sb_fee1 & tx_sb_dir while keeping budgetId = mfBudA1.id
  CPL.budget.openBudgetItemModal({ mode: 'edit-subbudget', catId: mfCatA.id, subId: mfSubA1.id, budgetId: mfBudA1.id, subBudgetId: sbFee1.id });
  await CPL.budget.handleBudgetItemDelete(); // Step 1 arm
  await CPL.budget.handleBudgetItemDelete(); // Step 2 delete
  assert.strictEqual(CPL.idx.subBudgetsById.has(sbFee1.id), false, 'Deleted sub-budget must be removed');
  assert.strictEqual(CPL.idx.txById.get('tx_sb_fee1').subBudgetId, '', 'Deleting sub-budget must clear tx subBudgetId');
  assert.strictEqual(CPL.idx.txById.get('tx_sb_fee1').budgetId, mfBudA1.id, 'Deleting sub-budget must preserve parent budgetId on tx');

  // 8) Budgets CSV, Transactions CSV & JSON merge round-trip
  const sbBudCsv = CPL.csv.buildBudgetsCSV();
  assert.ok(sbBudCsv.includes('Transport,Vehicle,Fuel & Tolls,Registration'), 'Budgets CSV must export sub-budget rows under their parent Budget Item');
  const parsedSbBudCsv = CPL.csv.parseBudgetsCSV(sbBudCsv);
  assert.ok(parsedSbBudCsv.subRows.some((r) => r.itemName === 'Fuel & Tolls' && r.subBudgetName === 'Registration' && r.goalDate === '2027-01-15'));

  // Import a new Sub-budget row via Budgets CSV merge
  const addSbCsv = [
    'Category,Sub-category,Budget Item,Sub-budget Item,Goal Date,Highlighted,Description',
    'Transport,Vehicle,Fuel & Tolls,Roadside Assist,2027-06-01,Yes,RACV cover'
  ].join('\n');
  const parsedAddSbCsv = CPL.csv.parseBudgetsCSV(addSbCsv);
  assert.strictEqual(parsedAddSbCsv.subAddedCount, 1);
  CPL.csv.applyBudgetCsvImport(parsedAddSbCsv, 'merge');
  CPL.db.rebuildIndexes();
  const importedRoadside = CPL.db.getSubBudgetByName(mfBudB1.id, 'Roadside Assist');
  assert.ok(importedRoadside && importedRoadside.goalDate === '2027-06-01' && importedRoadside.highlighted === true && importedRoadside.description === 'RACV cover', 'Budgets CSV merge must create new Sub-budget rows cleanly');

  const sbTxCsv = CPL.csv.buildTransactionsCSV([CPL.idx.txById.get('tx_sb_rego1')]);
  assert.ok(sbTxCsv.includes('Fuel & Tolls,Registration'), 'Transactions CSV must export Budget Item and Sub-budget Item');
  const parsedSbTxCsv = CPL.csv.parseTransactionsCSV(sbTxCsv);
  assert.strictEqual(parsedSbTxCsv.transactions[0].budgetId, mfBudB1.id);
  assert.strictEqual(parsedSbTxCsv.transactions[0].subBudgetId, sbRego.id, 'Transactions CSV import must resolve Sub-budget Item ID');

  // JSON import (merge) preserves and remaps colliding sub-budget IDs cleanly
  CPL.state.pendingImport = {
    kind: 'json',
    data: {
      accounts: [],
      categories: [{ id: 'cat_ext', name: 'Food & Dining', sortOrder: 0 }],
      subcategories: [{ id: 'sub_ext', categoryId: 'cat_ext', name: 'Groceries', sortOrder: 0 }],
      budgets: [{ id: 'bud_ext', subcategoryId: 'sub_ext', name: 'Supermarket', allocType: 'fixed', allocPeriod: 'month', allocCents: 40000 }],
      subbudgets: [{ id: 'sbud_ext_new', budgetId: 'bud_ext', name: 'Bakery Box', goalDate: '2027-03-01', highlighted: true }],
      months: [],
      transactions: [{ id: 'tx_ext_sb', date: '2026-12-15', type: 'expense', amountCents: 1800, description: 'Sourdough', budgetId: 'bud_ext', subBudgetId: 'sbud_ext_new' }],
      settings: {}
    }
  };
  await CPL.csv.applyImport('merge');
  const mergedBakery = CPL.db.getSubBudgetByName(mfBudA1.id, 'Bakery Box');
  assert.ok(mergedBakery, 'JSON merge must attach imported sub-budget to existing matching parent Budget Item');
  assert.strictEqual(CPL.idx.txById.get('tx_ext_sb').subBudgetId, mergedBakery.id, 'JSON merge must remap tx subBudgetId cleanly');
  console.log('✓ Level-4 Sub-budget items (CRUD, goals, direct/total spent, tx tagging, filters, bulk edit & CSV/JSON) passed');

  // 4z. v2.24.0 fixes: Bulk Edit combobox actions, CSV replace sub-budget-only orphan fix, collapsed highlight goal scoping,
  //     sanitizeTransaction empty accountId, commitTxBudgetComboTypedMatch sub-budget preservation, JSON merge reconciliation & perf
  // 1) Bulk Edit combobox: __clear_sub__ clears only subBudgetId; __clear__ clears all 4 fields; typing + Enter sets sub-budget
  CPL.state.selectedIds = new Set(['tx_sb_rego1']);
  for (const fn of elements.bulkEditBtn.listeners.click || []) fn({});
  const clearSubBtn = {
    dataset: { bulkAction: '__clear_sub__' },
    closest: (sel) => (sel === 'button[data-bulk-action]' ? clearSubBtn : null)
  };
  for (const fn of elements.bulkBudgetItemMenu.listeners.click || []) fn({ target: clearSubBtn });
  assert.strictEqual(elements.bulkBudgetAction.value, '__clear_sub__');
  await (elements.bulkEditForm.listeners.submit[0])({ preventDefault() {} });
  assert.strictEqual(CPL.idx.txById.get('tx_sb_rego1').subBudgetId, '', '__clear_sub__ must clear subBudgetId');
  assert.strictEqual(CPL.idx.txById.get('tx_sb_rego1').budgetId, mfBudB1.id, '__clear_sub__ must keep parent budgetId');

  // Type sub-budget name & press Enter in Bulk Edit combobox -> sets parent Budget Item + Sub-budget
  CPL.state.selectedIds = new Set(['tx_sb_rego1']);
  for (const fn of elements.bulkEditBtn.listeners.click || []) fn({});
  elements.bulkBudgetItemSearch.value = 'Registration';
  for (const fn of elements.bulkBudgetItemSearch.listeners.input || []) fn({ target: elements.bulkBudgetItemSearch });
  for (const fn of elements.bulkBudgetItemSearch.listeners.keydown || []) fn({ key: 'Enter', preventDefault() {} });
  assert.strictEqual(elements.bulkBudgetAction.value, '__set__');
  assert.strictEqual(elements.bulkSubBudgetItem.value, sbRego.id);
  await (elements.bulkEditForm.listeners.submit[0])({ preventDefault() {} });
  assert.strictEqual(CPL.idx.txById.get('tx_sb_rego1').subBudgetId, sbRego.id, 'Bulk combobox keyboard Enter must assign sub-budget');

  // __clear__ clears all 4 hierarchy fields
  CPL.state.selectedIds = new Set(['tx_sb_rego1']);
  for (const fn of elements.bulkEditBtn.listeners.click || []) fn({});
  const clearAllBtn = {
    dataset: { bulkAction: '__clear__' },
    closest: (sel) => (sel === 'button[data-bulk-action]' ? clearAllBtn : null)
  };
  for (const fn of elements.bulkBudgetItemMenu.listeners.click || []) fn({ target: clearAllBtn });
  await (elements.bulkEditForm.listeners.submit[0])({ preventDefault() {} });
  const clearedTx = CPL.idx.txById.get('tx_sb_rego1');
  assert.strictEqual(clearedTx.budgetId, '');
  assert.strictEqual(clearedTx.subBudgetId, '');
  assert.strictEqual(clearedTx.subcategoryId, '');
  assert.strictEqual(clearedTx.categoryId, '');

  // 2) Collapsed/Minimal parent with Highlighted-only filter must NOT leak soonest goal pill from non-highlighted sibling sub-budget
  CPL.state.subbudgets = [
    CPL.db.sanitizeSubBudget({ id: 'sb_hl_1', budgetId: mfBudA1.id, name: 'Highlighted Sub', highlighted: true, goalDate: '' }),
    CPL.db.sanitizeSubBudget({ id: 'sb_unhl_1', budgetId: mfBudA1.id, name: 'Urgent Non-HL', highlighted: false, goalDate: '2027-01-15' })
  ];
  mfBudA1.highlighted = false;
  mfBudA1.goalDate = '';
  CPL.db.rebuildIndexes();
  CPL.state.budgetMonth = '2026-12';
  CPL.state.budgetFilterHighlighted = true;
  CPL.state.settings.budgetViewMode = 'minimal';
  CPL.app.switchView('budgets');
  CPL.budget.renderBudgetList();
  assert.ok(elements.budgetListContainer.innerHTML.includes('Supermarket'), 'Parent with highlighted child must remain visible');
  assert.ok(
    !elements.budgetListContainer.innerHTML.includes('Urgent Non-HL'),
    'Minimal/collapsed parent with Highlighted filter ON must not leak goal pill from non-highlighted sibling sub-budget'
  );
  CPL.state.budgetFilterHighlighted = false;
  CPL.state.settings.budgetViewMode = 'standard';

  // 3) sanitizeTransaction preserves explicit empty accountId: '' (unassigned) while defaulting omitted accountId
  const explicitUnassigned = CPL.db.sanitizeTransaction({ description: 'Unassigned', amountCents: 500, accountId: '' });
  assert.strictEqual(explicitUnassigned.accountId, '', 'Explicit empty accountId must stay unassigned on sanitize/restore');
  const omittedAccTx = CPL.db.sanitizeTransaction({ description: 'Defaulted', amountCents: 500 });
  assert.strictEqual(omittedAccTx.accountId, CPL.db.getDefaultAccountId(), 'Omitted accountId should still default to first account');

  // 4) commitTxBudgetComboTypedMatch preserves selected sub-budget when parent Budget Item name is re-typed
  const txWithSub = CPL.db.sanitizeTransaction({
    id: 'tx_preserve_sb',
    date: '2026-12-20',
    type: 'expense',
    amountCents: 2500,
    description: 'Check preserve',
    categoryId: mfCatA.id,
    subcategoryId: mfSubA1.id,
    budgetId: mfBudA1.id,
    subBudgetId: 'sb_hl_1'
  });
  CPL.state.transactions.push(txWithSub);
  CPL.db.rebuildIndexes();
  CPL.app.openTxModal(txWithSub);
  assert.strictEqual(elements.txSubBudgetItem.value, 'sb_hl_1');
  elements.txBudgetItemSearch.value = mfBudA1.name; // re-type same parent budget item name
  for (const fn of elements.txBudgetItemSearch.listeners.input || []) fn({ target: elements.txBudgetItemSearch });
  // Blur / Tab commits typed match
  for (const fn of elements.txBudgetItemSearch.listeners.keydown || []) fn({ key: 'Tab', preventDefault() {} });
  assert.strictEqual(elements.txBudgetItem.value, mfBudA1.id);
  assert.strictEqual(elements.txSubBudgetItem.value, 'sb_hl_1', 'Re-typing same parent Budget Item must preserve selected sub-budget');
  CPL.utils.closeDialog(elements.txDialog);

  // 5) Budgets CSV Replace with ONLY a sub-budget row for an existing Budget Item must NOT orphan its parent Budget Item
  const replaceSubOnlyCsv = [
    'Category,Sub-category,Budget Item,Sub-budget Item,Goal Date',
    'Food & Dining,Groceries,Supermarket,Weekly Box,2027-04-01'
  ].join('\n');
  const parsedSubOnlyReplace = CPL.csv.parseBudgetsCSV(replaceSubOnlyCsv);
  CPL.csv.applyBudgetCsvImport(parsedSubOnlyReplace, 'replace');
  CPL.db.rebuildIndexes();
  const snapAfterSubOnly = CPL.budget.computeBudgetSnapshot('2026-12');
  const keptSupermarket = CPL.db.getBudgetByName('Supermarket');
  assert.ok(keptSupermarket, 'Existing parent Budget Item must be preserved on sub-budget-only replace');
  assert.ok(CPL.idx.subcategoriesById.has(keptSupermarket.subcategoryId), 'Parent Budget Item subcategoryId must remain valid (not orphaned)');
  assert.strictEqual(snapAfterSubOnly.groups.length, 1, 'Preserved parent Budget Item must appear in computeBudgetSnapshot');
  assert.ok(CPL.db.getSubBudgetByName(keptSupermarket.id, 'Weekly Box'), 'Imported sub-budget must attach to preserved parent');

  // 6) JSON Merge: colliding Budget Item name reconciles tx categoryId/subcategoryId AND renaming same-ID sub-budget cleans stale key
  const keptBox = CPL.db.getSubBudgetByName(keptSupermarket.id, 'Weekly Box');
  CPL.state.pendingImport = {
    kind: 'json',
    data: {
      accounts: [],
      categories: [{ id: 'cat_diff', name: 'Other Cat', sortOrder: 0 }],
      subcategories: [{ id: 'sub_diff', categoryId: 'cat_diff', name: 'Other Sub', sortOrder: 0 }],
      budgets: [{ id: 'bud_diff', subcategoryId: 'sub_diff', name: 'Supermarket', allocType: 'fixed', allocPeriod: 'month', allocCents: 30000 }],
      subbudgets: [
        { id: keptBox.id, budgetId: 'bud_diff', name: 'Organic Box' }, // same ID renamed -> must free old "Weekly Box" key
        { id: 'sb_reused_name', budgetId: 'bud_diff', name: 'Weekly Box' } // reuses freed "Weekly Box" name cleanly
      ],
      months: [],
      transactions: [{
        id: 'tx_reconcile_cat',
        date: '2026-12-21',
        type: 'expense',
        amountCents: 1200,
        description: 'Reconcile test',
        categoryId: 'cat_stale_wrong',
        subcategoryId: 'sub_stale_wrong',
        budgetId: 'bud_diff',
        subBudgetId: 'sb_reused_name'
      }],
      settings: {}
    }
  };
  await CPL.csv.applyImport('merge');
  const winningBud = CPL.idx.budgetsById.get(keptSupermarket.id);
  const winningSubcat = CPL.idx.subcategoriesById.get(winningBud.subcategoryId);
  const reconciledTx = CPL.idx.txById.get('tx_reconcile_cat');
  assert.strictEqual(reconciledTx.budgetId, keptSupermarket.id);
  assert.strictEqual(reconciledTx.subcategoryId, winningSubcat.id, 'JSON merge must reconcile tx subcategoryId to winning budget parent');
  assert.strictEqual(reconciledTx.categoryId, winningSubcat.categoryId, 'JSON merge must reconcile tx categoryId to winning budget parent');
  assert.ok(CPL.db.getSubBudgetByName(keptSupermarket.id, 'Organic Box'), 'Renamed sub-budget should exist');
  assert.ok(CPL.db.getSubBudgetByName(keptSupermarket.id, 'Weekly Box'), 'Freed sub-budget name should be cleanly claimable in same merge');

  // 7) Performance check: setAccountSort does not redundantly bump state.dataVersion
  const dvBeforeSort = CPL.state.dataVersion;
  await CPL.app.setAccountSort('alpha');
  assert.strictEqual(CPL.state.dataVersion, dvBeforeSort, 'setAccountSort should not unnecessarily bump dataVersion');

  // 8) Welcome meta includes sub-budget count & budget item + button sits under Live balance column
  CPL.app.switchView('budgets');
  CPL.budget.renderBudgetList();
  assert.ok(
    elements.budgetListContainer.innerHTML.includes('class="budget-row-live-col"') &&
    elements.budgetListContainer.innerHTML.includes('class="budget-row-live-actions"') &&
    !elements.budgetListContainer.innerHTML.includes('budget-row-side-actions'),
    'Budget item + button should sit inside .budget-row-live-col under the live total'
  );
  CPL.app.switchView('welcome');
  assert.ok(elements.welcomeMeta.textContent.includes('sub-budget'), 'Welcome meta should include sub-budget count');
  console.log('✓ v2.24.0 fixes (Bulk Edit combobox, CSV replace orphan fix, highlight goal scoping, JSON merge reconciliation & perf) passed');

  // 5. v2.24.4 quality & a11y fixes
  // 5a) Income input focus/blur without edit does NOT create a months record or set budgetsCustomized;
  //     invalid formula on blur resets value and shows formula error toast
  CPL.state.months = [];
  CPL.state.settings.budgetsCustomized = false;
  CPL.state.settings.defaultIncomeCents = 0;
  CPL.state.budgetMonth = '2027-03';
  elements.budgetMonthlyIncomeInput.value = '';
  for (const fn of elements.budgetMonthlyIncomeInput.listeners.blur || []) {
    await fn({ target: elements.budgetMonthlyIncomeInput });
  }
  assert.strictEqual(CPL.state.months.length, 0, 'Blurring untouched income input must not create a months record');
  assert.strictEqual(CPL.state.settings.budgetsCustomized, false, 'Blurring untouched income input must not set budgetsCustomized');

  elements.budgetMonthlyIncomeInput.value = '2500+';
  for (const fn of elements.budgetMonthlyIncomeInput.listeners.input || []) {
    fn({ target: elements.budgetMonthlyIncomeInput });
  }
  for (const fn of elements.budgetMonthlyIncomeInput.listeners.blur || []) {
    await fn({ target: elements.budgetMonthlyIncomeInput });
  }
  assert.strictEqual(elements.budgetMonthlyIncomeInput.value, '', 'Invalid income formula should reset input cleanly');
  assert.ok(/formula syntax/i.test(elements.toast.textContent), 'Invalid income formula on blur must show error toast');

  // 5b) Currency sanitization strips HTML-breaking characters and falls back cleanly
  assert.strictEqual(CPL.utils.sanitizeCurrencySymbol('<b>$'), 'b$');
  assert.strictEqual(CPL.utils.sanitizeCurrencySymbol('<>"\'&'), '$');
  assert.strictEqual(CPL.db.sanitizeSettings({ currency: '<A$>' }).currency, 'A$');
  elements.customCurrencyInput.value = '<£&';
  for (const fn of elements.saveCurrencyBtn.listeners.click || []) fn({});
  assert.strictEqual(CPL.state.settings.currency, '£', '#saveCurrencyBtn must sanitize currency symbol');
  assert.strictEqual(elements.customCurrencyInput.value, '£');
  // Restore '$' for consistency
  elements.customCurrencyInput.value = '$';
  for (const fn of elements.saveCurrencyBtn.listeners.click || []) fn({});

  // 5c) CSV import sortOrder: sequential 0,1,2 for new sub-budgets & monotonic max+1 for new accounts after deletion
  CPL.state.accounts = [
    CPL.db.sanitizeAccount({ id: 'acc_gap_1', name: 'Primary', sortOrder: 0 }),
    CPL.db.sanitizeAccount({ id: 'acc_gap_2', name: 'Reserve', sortOrder: 5 })
  ];
  CPL.state.categories = [CPL.db.sanitizeCategory({ id: 'cat_so', name: 'Cars', sortOrder: 0 })];
  CPL.state.subcategories = [CPL.db.sanitizeSubcategory({ id: 'sub_so', categoryId: 'cat_so', name: 'Upkeep', sortOrder: 0 })];
  CPL.state.budgets = [CPL.db.sanitizeBudget({ id: 'bud_so', subcategoryId: 'sub_so', accountId: 'acc_gap_1', name: 'Auto Fund', sortOrder: 0 })];
  CPL.state.subbudgets = [];
  CPL.db.rebuildIndexes();
  const parsedTxNewAcc = CPL.csv.parseTransactionsCSV([
    'Date,Signed Amount,Description,Bank Account',
    '2026-12-22,-15.00,Coffee,New Card A',
    '2026-12-23,-20.00,Lunch,New Card B'
  ].join('\n'));
  assert.strictEqual(parsedTxNewAcc.newAccounts.length, 2);
  assert.strictEqual(parsedTxNewAcc.newAccounts[0].sortOrder, 6, 'New CSV account must get max existing sortOrder + 1');
  assert.strictEqual(parsedTxNewAcc.newAccounts[1].sortOrder, 7, 'Subsequent new CSV accounts must increment monotonically');

  const parsedSubSeqCsv = CPL.csv.parseBudgetsCSV([
    'Category,Sub-category,Budget Item,Sub-budget Item',
    'Cars,Upkeep,Auto Fund,Tyres',
    'Cars,Upkeep,Auto Fund,Service',
    'Cars,Upkeep,Auto Fund,Wipers'
  ].join('\n'));
  CPL.csv.applyBudgetCsvImport(parsedSubSeqCsv, 'merge');
  CPL.db.rebuildIndexes();
  const createdSbs = CPL.db.getSubBudgetsForBudget('bud_so').map((sb) => sb.sortOrder);
  assert.deepStrictEqual([...createdSbs], [0, 1, 2], 'New sub-budgets from Budgets CSV must receive sequential 0,1,2 sortOrder');

  // 5d) Combobox aria-activedescendant & currency preset aria-pressed
  elements.txBudgetItemSearch.value = 'Tyres';
  for (const fn of elements.txBudgetItemSearch.listeners.input || []) fn({ target: elements.txBudgetItemSearch });
  assert.strictEqual(elements.txBudgetItemSearch.getAttribute('aria-activedescendant'), 'txBudgetItemMenu-opt-0');
  assert.ok(elements.txBudgetItemMenu.innerHTML.includes('id="txBudgetItemMenu-opt-0"'), 'Active option must have matching DOM id');
  for (const fn of elements.txBudgetItemSearch.listeners.keydown || []) fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(elements.txBudgetItemSearch.getAttribute('aria-activedescendant'), undefined, 'Closing combobox must clear aria-activedescendant');

  const origQsa = sandbox.document.querySelectorAll;
  const chipUsd = makeEl('__chipUsd'); chipUsd.dataset.currency = '$';
  const chipAud = makeEl('__chipAud'); chipAud.dataset.currency = 'A$';
  sandbox.document.querySelectorAll = (sel) => (sel === '#currencyPresets .chip-btn' ? [chipUsd, chipAud] : origQsa(sel));
  CPL.state.settings.currency = 'A$';
  CPL.app.openManageModal('display');
  assert.strictEqual(chipUsd.getAttribute('aria-pressed'), 'false');
  assert.strictEqual(chipAud.getAttribute('aria-pressed'), 'true');
  CPL.utils.closeDialog(elements.manageDialog);
  sandbox.document.querySelectorAll = origQsa;
  CPL.state.settings.currency = '$';

  // 5e) Multi-device JSON merge deduplicates Accounts, Categories & Sub-categories by name and remaps all 6 FKs
  CPL.state.accounts = [
    CPL.db.sanitizeAccount({ id: 'dev1_acc_chk', name: 'Checking', shortName: 'CHK', color: '#2563eb', sortOrder: 0 })
  ];
  CPL.state.categories = [
    CPL.db.sanitizeCategory({ id: 'dev1_cat_food', name: 'Food', description: 'Local desc', sortOrder: 0 })
  ];
  CPL.state.subcategories = [
    CPL.db.sanitizeSubcategory({ id: 'dev1_sub_groc', categoryId: 'dev1_cat_food', name: 'Groceries', sortOrder: 0 })
  ];
  CPL.state.budgets = [
    CPL.db.sanitizeBudget({ id: 'dev1_bud_sup', subcategoryId: 'dev1_sub_groc', accountId: 'dev1_acc_chk', name: 'Supermarket', allocCents: 40000, sortOrder: 0 })
  ];
  CPL.state.subbudgets = [
    CPL.db.sanitizeSubBudget({ id: 'dev1_sb_fresh', budgetId: 'dev1_bud_sup', name: 'Fresh Produce', sortOrder: 0 })
  ];
  CPL.state.transactions = [];
  CPL.state.months = [];
  CPL.db.rebuildIndexes();
  CPL.state.pendingImport = {
    kind: 'json',
    data: {
      accounts: [
        { id: 'dev2_acc_chk', name: 'checking', shortName: '', color: '', sortOrder: 2 },
        { id: 'dev2_acc_sav', name: 'Savings', shortName: 'SAV', color: '#059669', sortOrder: 1 }
      ],
      categories: [{ id: 'dev2_cat_food', name: 'FOOD', description: '', sortOrder: 3 }],
      subcategories: [{ id: 'dev2_sub_groc', categoryId: 'dev2_cat_food', name: 'groceries', description: 'Incoming desc', sortOrder: 2 }],
      budgets: [{ id: 'dev2_bud_sup', subcategoryId: 'dev2_sub_groc', accountId: 'dev2_acc_chk', name: 'supermarket', allocCents: 45000 }],
      subbudgets: [{ id: 'dev2_sb_fresh', budgetId: 'dev2_bud_sup', name: 'fresh produce' }],
      months: [{ ym: '2026-12', incomeCents: 300000, prevBalancesCents: { dev2_bud_sup: 5000 } }],
      transactions: [
        {
          id: 'tx_md_1', date: '2026-12-20', type: 'expense', amountCents: 4200, description: 'Apples',
          accountId: 'dev2_acc_chk', coveredByAccountId: 'dev2_acc_sav',
          categoryId: 'dev2_cat_food', subcategoryId: 'dev2_sub_groc',
          budgetId: 'dev2_bud_sup', subBudgetId: 'dev2_sb_fresh'
        },
        {
          id: 'tx_md_2', date: '2026-12-21', type: 'expense', amountCents: 1800, description: 'Partial cat only',
          accountId: 'dev2_acc_chk', categoryId: 'dev2_cat_food', subcategoryId: 'dev2_sub_groc', budgetId: '', subBudgetId: ''
        }
      ],
      settings: {}
    }
  };
  await CPL.csv.applyImport('merge');
  assert.strictEqual(CPL.state.accounts.length, 2, 'JSON merge must not duplicate Checking');
  assert.strictEqual(CPL.idx.accountsById.get('dev1_acc_chk').color, '#2563eb', 'Colliding account must keep existing color when incoming is blank');
  assert.strictEqual(CPL.idx.accountsById.get('dev1_acc_chk').shortName, 'CHK', 'Colliding account must keep existing shortName when incoming is blank');
  assert.strictEqual(CPL.state.categories.length, 1, 'JSON merge must not duplicate Food category');
  assert.strictEqual(CPL.idx.categoriesById.get('dev1_cat_food').description, 'Local desc', 'Colliding category must preserve local description when incoming is blank');
  assert.strictEqual(CPL.state.subcategories.length, 1, 'JSON merge must not duplicate Groceries sub-category');
  assert.strictEqual(CPL.idx.subcategoriesById.get('dev1_sub_groc').description, 'Incoming desc', 'Colliding sub-category should accept incoming non-empty description');
  assert.strictEqual(CPL.state.budgets.length, 1, 'JSON merge must not duplicate Supermarket budget');
  assert.strictEqual(CPL.state.subbudgets.length, 1, 'JSON merge must not duplicate Fresh Produce sub-budget');
  const mdTx1 = CPL.idx.txById.get('tx_md_1');
  assert.strictEqual(mdTx1.accountId, 'dev1_acc_chk');
  assert.strictEqual(mdTx1.coveredByAccountId, 'dev2_acc_sav');
  assert.strictEqual(mdTx1.categoryId, 'dev1_cat_food');
  assert.strictEqual(mdTx1.subcategoryId, 'dev1_sub_groc');
  assert.strictEqual(mdTx1.budgetId, 'dev1_bud_sup');
  assert.strictEqual(mdTx1.subBudgetId, 'dev1_sb_fresh');
  const mdTx2 = CPL.idx.txById.get('tx_md_2');
  assert.strictEqual(mdTx2.accountId, 'dev1_acc_chk');
  assert.strictEqual(mdTx2.categoryId, 'dev1_cat_food');
  assert.strictEqual(mdTx2.subcategoryId, 'dev1_sub_groc');

  // 5f) Budget row ARIA structure: no role="button" wrapper around nested <button>s
  CPL.state.settings.budgetViewMode = 'standard';
  CPL.budget.renderBudgetList();
  const ariaBudgetHtml = elements.budgetListContainer.innerHTML;
  assert.ok(!/class="budget-row[^"]*"\s+role="button"/.test(ariaBudgetHtml), '.budget-row div must not have role="button"');
  assert.ok(ariaBudgetHtml.includes('<button type="button" class="budget-row-name budget-row-name-btn" data-budget-action="edit-item"'), 'Budget item name must be a native edit-item button');
  assert.ok(ariaBudgetHtml.includes('class="budget-row-live-col"') && ariaBudgetHtml.includes('class="budget-row-live-actions"'), 'Budget row live column & actions must remain siblings');
  assert.ok(html.includes('id="currencyPresets" role="group" aria-label="Currency presets"'), 'index.html #currencyPresets must expose ARIA group semantics');
  assert.ok(css.includes('.budget-row-name-btn::after'), 'styles.css must include stretched-link overlay for .budget-row-name-btn');
  console.log('✓ v2.24.4 quality & a11y fixes (income blur, currency sanitize, sortOrder, ARIA, multi-device JSON merge) passed');

  // 6. In-memory IndexedDB smoke test (fresh v2 creation, v1->v2 migration, CRUD & store-scope guard)
  function createMockIndexedDB({ initialVersion = 0, seedStores = {} } = {}) {
    let dbVersion = initialVersion;
    const storeDefs = new Map();
    const storeData = new Map();
    for (const [name, def] of Object.entries(seedStores)) {
      storeDefs.set(name, { keyPath: def.keyPath, indexes: new Set(def.indexes || []) });
      const rows = new Map();
      for (const r of def.rows || []) rows.set(r[def.keyPath], JSON.parse(JSON.stringify(r)));
      storeData.set(name, rows);
    }
    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const makeTx = (storeNames, mode, isUpgrade = false) => {
      const allowed = new Set(Array.isArray(storeNames) ? storeNames : [storeNames]);
      let pendingOps = 0;
      let finishScheduled = false;
      const maybeComplete = () => {
        if (finishScheduled && pendingOps === 0 && typeof tx.oncomplete === 'function') {
          tx.oncomplete({});
        }
      };
      const tx = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore(name) {
          if (!isUpgrade && !allowed.has(name)) {
            throw new Error(`NotFoundError: Store "${name}" is not in transaction scope`);
          }
          const def = storeDefs.get(name);
          const rows = storeData.get(name);
          if (!def || !rows) throw new Error(`NotFoundError: Store "${name}" does not exist`);
          const schedule = (fn) => {
            const req = { result: undefined, error: null, onsuccess: null, onerror: null };
            pendingOps++;
            setTimeout(() => {
              try {
                req.result = fn();
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
              } catch (err) {
                req.error = err;
                tx.error = err;
                if (typeof req.onerror === 'function') req.onerror({ target: req });
                if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
              } finally {
                pendingOps--;
                maybeComplete();
              }
            }, 0);
            return req;
          };
          return {
            indexNames: { contains: (idxName) => def.indexes.has(idxName) },
            createIndex(idxName) { def.indexes.add(idxName); },
            getAll() { return schedule(() => Array.from(rows.values()).map(clone)); },
            put(rec) {
              if (mode === 'readonly') throw new Error('ReadOnlyError');
              return schedule(() => {
                const key = rec[def.keyPath];
                rows.set(key, clone(rec));
                return key;
              });
            },
            delete(key) {
              if (mode === 'readonly') throw new Error('ReadOnlyError');
              return schedule(() => { rows.delete(key); });
            },
            clear() {
              if (mode === 'readonly') throw new Error('ReadOnlyError');
              return schedule(() => { rows.clear(); });
            }
          };
        }
      };
      tx._finish = () => {
        finishScheduled = true;
        setTimeout(maybeComplete, 0);
      };
      return tx;
    };

    const api = {
      _storeDefs: storeDefs,
      _storeData: storeData,
      open(_name, targetVersion) {
        const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null, transaction: null };
        const db = {
          get objectStoreNames() {
            return { contains: (n) => storeDefs.has(n) };
          },
          createObjectStore(name, { keyPath }) {
            storeDefs.set(name, { keyPath, indexes: new Set() });
            storeData.set(name, new Map());
            return {
              indexNames: { contains: (idxName) => storeDefs.get(name).indexes.has(idxName) },
              createIndex(idxName) { storeDefs.get(name).indexes.add(idxName); }
            };
          },
          transaction(storeNames, mode) {
            const tx = makeTx(storeNames, mode, false);
            tx._finish();
            return tx;
          },
          close() {},
          onversionchange: null
        };
        setTimeout(() => {
          if (targetVersion > dbVersion) {
            dbVersion = targetVersion;
            const upgradeTx = makeTx([], 'versionchange', true);
            req.result = db;
            req.transaction = upgradeTx;
            if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
          }
          req.result = db;
          if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
        }, 0);
        return req;
      }
    };
    return api;
  }

  // Fresh v2 IndexedDB creation + full CRUD round-trip
  const freshIdb = createMockIndexedDB();
  const idbEnv = createSandbox({ indexedDB: freshIdb });
  await new Promise((r) => setTimeout(r, 40));
  assert.strictEqual(idbEnv.sandbox.CPL.state.usingFallback, false, 'App should use IndexedDB when available');
  assert.deepStrictEqual(
    Array.from(freshIdb._storeDefs.keys()).sort(),
    ['accounts', 'budgets', 'categories', 'months', 'settings', 'subbudgets', 'subcategories', 'transactions']
  );
  assert.ok(freshIdb._storeDefs.get('subcategories').indexes.has('by_category'));
  assert.ok(freshIdb._storeDefs.get('budgets').indexes.has('by_subcategory'));
  assert.ok(freshIdb._storeDefs.get('budgets').indexes.has('by_account'));
  assert.ok(freshIdb._storeDefs.get('subbudgets').indexes.has('by_budget'));
  assert.ok(freshIdb._storeDefs.get('transactions').indexes.has('by_date'));
  assert.ok(freshIdb._storeDefs.get('transactions').indexes.has('by_account'));
  assert.ok(freshIdb._storeDefs.get('transactions').indexes.has('by_budget'));
  assert.ok(freshIdb._storeDefs.get('transactions').indexes.has('by_subbudget'));

  const idbDb = idbEnv.sandbox.CPL.db;
  assert.strictEqual(await idbDb.putRecord('transactions', { id: 'idb_tx_1', date: '2026-12-01', type: 'expense', amountCents: 1234 }), true);
  assert.strictEqual(await idbDb.putMany('transactions', [
    { id: 'idb_tx_2', date: '2026-12-02', type: 'expense', amountCents: 500 },
    { id: 'idb_tx_3', date: '2026-12-03', type: 'income', amountCents: 9000 }
  ]), true);
  assert.strictEqual(await idbDb.saveSetting('currency', 'A$'), true);
  assert.strictEqual(await idbDb.saveSettings({ density: 'compact', showNotes: true }), true);
  assert.strictEqual(await idbDb.runAtomic(['settings'], (tx) => tx.objectStore('settings').put({ key: 'budgetsCustomized', value: true })), true);
  // Confirm store-scope guard rejects out-of-scope access cleanly
  const outOfScopeOk = await idbDb.runAtomic(['accounts'], (tx) => tx.objectStore('transactions').put({ id: 'bad' }));
  assert.strictEqual(outOfScopeOk, false, 'runAtomic must reject writes to stores outside transaction scope');
  assert.strictEqual(await idbDb.deleteRecord('transactions', 'idb_tx_1'), true);
  assert.strictEqual(await idbDb.deleteMany('transactions', ['idb_tx_2']), true);
  const reloaded = await idbDb.loadAll();
  assert.strictEqual(reloaded.transactions.length, 1);
  assert.strictEqual(reloaded.transactions[0].id, 'idb_tx_3');
  assert.strictEqual(reloaded.settings.currency, 'A$');
  assert.strictEqual(reloaded.settings.density, 'compact');
  assert.strictEqual(reloaded.settings.budgetsCustomized, true);

  // v1 -> v2 upgrade preserves existing rows and adds subbudgets store + by_subbudget index
  const v1Idb = createMockIndexedDB({
    initialVersion: 1,
    seedStores: {
      accounts: { keyPath: 'id', rows: [{ id: 'acc_v1', name: 'Old Checking', sortOrder: 0 }] },
      categories: { keyPath: 'id', rows: [] },
      subcategories: { keyPath: 'id', indexes: ['by_category'], rows: [] },
      budgets: { keyPath: 'id', indexes: ['by_subcategory', 'by_account'], rows: [] },
      months: { keyPath: 'ym', rows: [] },
      transactions: { keyPath: 'id', indexes: ['by_date', 'by_account', 'by_budget'], rows: [{ id: 'tx_v1', date: '2026-11-01', type: 'expense', amountCents: 2500 }] },
      settings: { keyPath: 'key', rows: [{ key: 'initialized', value: true }] }
    }
  });
  const v1Env = createSandbox({ indexedDB: v1Idb });
  await new Promise((r) => setTimeout(r, 40));
  assert.strictEqual(v1Env.sandbox.CPL.state.usingFallback, false);
  assert.ok(v1Idb._storeDefs.has('subbudgets'), 'v1->v2 upgrade must create subbudgets store');
  assert.ok(v1Idb._storeDefs.get('transactions').indexes.has('by_subbudget'), 'v1->v2 upgrade must add by_subbudget index');
  assert.strictEqual(v1Env.sandbox.CPL.state.accounts[0].name, 'Old Checking', 'v1->v2 upgrade must preserve existing accounts');
  assert.strictEqual(v1Env.sandbox.CPL.state.transactions[0].id, 'tx_v1', 'v1->v2 upgrade must preserve existing transactions');
  console.log('✓ IndexedDB smoke test (fresh v2 schema, v1->v2 upgrade, atomic CRUD & store-scope guard) passed');

  // 5. Mobile bottom navigation bar & version sync checks
  const appTopMatch = html.match(/<div class="app-top">([\s\S]*?)<\/div>\s*<main class="main-wrap">/);
  assert.ok(appTopMatch, 'Expected <div class="app-top"> wrapping header and nav before <main class="main-wrap">');
  const appTopHtml = appTopMatch[1];
  const headerCloseIdx = appTopHtml.indexOf('</header>');
  const navOpenIdx = appTopHtml.indexOf('<nav class="nav-bar"');
  assert.ok(headerCloseIdx > 0 && navOpenIdx > headerCloseIdx, '<nav class="nav-bar"> must be a sibling after </header> inside .app-top');

  const navBlockMatch = appTopHtml.match(/<nav class="nav-bar"[\s\S]*?<\/nav>/);
  assert.ok(navBlockMatch, 'Expected <nav class="nav-bar"> block inside .app-top');
  const navIconSvgs = [...navBlockMatch[0].matchAll(/<svg\b[^>]*>/g)].map((m) => m[0]);
  assert.strictEqual(navIconSvgs.length, 3, 'Expected 3 decorative inline SVG icons in .nav-bar');
  for (const svgTag of navIconSvgs) {
    assert.ok(svgTag.includes('class="nav-icon"'), `Expected class="nav-icon" on nav SVG: ${svgTag}`);
    assert.ok(svgTag.includes('aria-hidden="true"'), `Expected aria-hidden="true" on nav SVG: ${svgTag}`);
  }

  const mobileStart = css.indexOf('@media (max-width: 600px)');
  const reducedMotionStart = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(mobileStart > 0 && reducedMotionStart > mobileStart, 'Expected @media (max-width: 600px) block before prefers-reduced-motion');
  const mobileCss = css.slice(mobileStart, reducedMotionStart);
  assert.ok(/\.app-top\s*\{[^}]*display:\s*contents/.test(mobileCss), 'Mobile .app-top must set display: contents');
  assert.ok(/\.app-header\s*\{[^}]*position:\s*sticky/.test(mobileCss), 'Mobile .app-header must stay position: sticky');
  assert.ok(/\.nav-bar\s*\{[^}]*position:\s*fixed[^}]*bottom:\s*0/.test(mobileCss), 'Mobile .nav-bar must be position: fixed; bottom: 0');
  assert.ok(/\.nav-bar\s*\{[^}]*env\(safe-area-inset-bottom/.test(mobileCss), 'Mobile .nav-bar must respect env(safe-area-inset-bottom)');
  assert.ok(/\.nav-inner\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(mobileCss), 'Mobile .nav-inner must use 3 equal-width columns');
  assert.ok(/\.nav-btn\s*\{[^}]*min-height:\s*var\(--mobile-nav-height\)/.test(mobileCss), 'Mobile .nav-btn must use var(--mobile-nav-height)');
  assert.ok(/\.nav-btn\.active\s*\{[^}]*border-top-color:\s*var\(--primary\)/.test(mobileCss), 'Mobile .nav-btn.active must highlight top border with var(--primary)');
  assert.ok(/\.fab\s*\{[^}]*var\(--mobile-nav-height\)/.test(mobileCss), 'Mobile .fab must clear var(--mobile-nav-height)');
  assert.ok(/\.toast\s*\{[^}]*var\(--mobile-nav-height\)/.test(mobileCss), 'Mobile .toast must clear var(--mobile-nav-height)');
  assert.ok(/\.main-wrap\s*\{[^}]*var\(--mobile-nav-height\)/.test(mobileCss), 'Mobile .main-wrap must pad bottom past var(--mobile-nav-height)');

  const aboutVersionMatch = html.match(/id="aboutVersion"[^>]*>([^<]+)</);
  assert.ok(aboutVersionMatch, 'Expected #aboutVersion element in index.html');
  assert.strictEqual(aboutVersionMatch[1].trim(), `v${CPL.config.APP_VERSION}`, '#aboutVersion must match APP_VERSION');
  console.log('✓ Mobile bottom navigation bar & version sync checks passed');

  // 6. v2.24.7 Details view deduplication (formatAllocBadge, balance metrics & Option B goal summary)
  assert.strictEqual(CPL.budget.formatAllocBadge('fixed', 10000, 0, 'month', 10000), '');
  assert.strictEqual(CPL.budget.formatAllocBadge('fixed', 2500, 0, 'week', 10871), '$25.00/wk');
  assert.strictEqual(CPL.budget.formatAllocBadge('fixed', 120000, 0, 'year', 10000), '$1,200.00/yr');
  assert.strictEqual(CPL.budget.formatAllocBadge('pct_income', 0, 10, 'month', 50000), '10% income');
  assert.strictEqual(CPL.budget.formatAllocBadge('pct_remainder', 0, 25, 'month', 25000), '25% remainder');

  const dvCat = CPL.state.categories[0];
  const dvSub = CPL.db.getSubcategoriesForCat(dvCat.id)[0];
  const dvAcc = CPL.state.accounts[0];
  const prevBudgets = CPL.state.budgets;
  const prevMonth = CPL.state.budgetMonth;
  const prevViewMode = CPL.state.settings.budgetViewMode;
  const prevHideZero = CPL.state.budgetHideZero;
  const prevOnlyHl = CPL.state.budgetOnlyHighlighted;
  const prevMonths = CPL.state.months;
  const prevCollapsedCats = new Set(CPL.state.budgetCollapsedCatIds);

  CPL.state.budgetMonth = '2026-12';
  CPL.state.settings.budgetViewMode = 'details';
  CPL.state.budgetHideZero = false;
  CPL.state.budgetOnlyHighlighted = false;
  CPL.state.budgetCollapsedCatIds.clear();
  CPL.state.months = [{ ym: '2026-12', incomeCents: 500000, prevBalancesCents: {} }];
  CPL.state.budgets = [
    CPL.db.sanitizeBudget({
      id: 'bud_dv_due',
      subcategoryId: dvSub.id,
      name: 'Due Unmet',
      accountId: dvAcc.id,
      allocType: 'fixed',
      allocPeriod: 'month',
      allocCents: 10000,
      defaultPrevCents: 0,
      goalDate: '2027-02-01',
      goalAmountCents: 50000,
      goalMonthlySpendCents: 0,
      sortOrder: 0
    }),
    CPL.db.sanitizeBudget({
      id: 'bud_dv_amt',
      subcategoryId: dvSub.id,
      name: 'Amount Only',
      accountId: dvAcc.id,
      allocType: 'fixed',
      allocPeriod: 'week',
      allocCents: 2500,
      defaultPrevCents: 0,
      goalDate: '',
      goalAmountCents: 40000,
      goalMonthlySpendCents: 2000,
      sortOrder: 1
    }),
    CPL.db.sanitizeBudget({
      id: 'bud_dv_met',
      subcategoryId: dvSub.id,
      name: 'Goal Met',
      accountId: dvAcc.id,
      allocType: 'fixed',
      allocPeriod: 'month',
      allocCents: 10000,
      defaultPrevCents: 50000,
      goalDate: '2027-03-01',
      goalAmountCents: 40000,
      goalMonthlySpendCents: 0,
      sortOrder: 2
    })
  ];
  CPL.db.rebuildIndexes();
  CPL.budget.renderBudgetList();
  const dvHtml = elements.budgetListContainer.innerHTML;

  const dvDueRow = sliceBudgetBlock(dvHtml, dvHtml.indexOf('data-budget-id="bud_dv_due"'));
  assert.ok(!dvDueRow.includes('budget-alloc-pill'), 'Fixed monthly item must omit allocation badge in Details');
  assert.ok(dvDueRow.includes('Last mo ') && dvDueRow.includes('Start ') && dvDueRow.includes('Txns '), 'Details metrics must show Last mo, Start, and Txns');
  assert.ok(!dvDueRow.includes('Budget/mo:'), 'Details metrics must omit repeated Budget/mo:');
  assert.ok(dvDueRow.includes('budget-goal-pill') && dvDueRow.includes('-$200.00'), 'Date+Amount pill must remain with projected diff');
  assert.ok(dvDueRow.includes('Goal:') && dvDueRow.includes('ETA:') && dvDueRow.includes('Ideal:'), 'Date+Amount details must show Goal, ETA, and Ideal');
  assert.ok(!dvDueRow.includes('At due date:'), 'Date+Amount details must omit repeated At due date:');

  const dvAmtRow = sliceBudgetBlock(dvHtml, dvHtml.indexOf('data-budget-id="bud_dv_amt"'));
  assert.ok(dvAmtRow.includes('$25.00/wk') && !dvAmtRow.includes('→'), 'Weekly badge must show rule without converted /mo arrow');
  assert.ok(dvAmtRow.includes('budget-goal-pill') && dvAmtRow.includes('Goal $400.00'), 'Amount-only pill must keep Goal amount and ETA');
  assert.ok(dvAmtRow.includes('Target:') && dvAmtRow.includes('of budget') && dvAmtRow.includes('Est. spend:'), 'Amount-only details must show Target of budget and Est. spend');
  assert.ok(!dvAmtRow.includes('<span>Goal:') && !dvAmtRow.includes('<span>ETA:'), 'Amount-only details must omit repeated Goal and ETA');

  const dvMetRow = sliceBudgetBlock(dvHtml, dvHtml.indexOf('data-budget-id="bud_dv_met"'));
  assert.ok(dvMetRow.includes('budget-goal-pill') && dvMetRow.includes('Funded'), 'Met goal pill must keep Funded label');
  assert.ok(dvMetRow.includes('<span>Goal: <strong>$400.00</strong>'), 'Met goal details must show Goal amount');
  assert.ok(!dvMetRow.includes('Status:') && !dvMetRow.includes('At due date:'), 'Met goal details must omit Status: Funded and At due date:');

  CPL.state.budgets = prevBudgets;
  CPL.state.budgetMonth = prevMonth;
  CPL.state.settings.budgetViewMode = prevViewMode;
  CPL.state.budgetHideZero = prevHideZero;
  CPL.state.budgetOnlyHighlighted = prevOnlyHl;
  CPL.state.months = prevMonths;
  CPL.state.budgetCollapsedCatIds = prevCollapsedCats;
  CPL.db.rebuildIndexes();
  console.log('✓ v2.24.7 Details view deduplication (alloc pill, metrics & Option B goals) passed');

  // 7. v2.24.8 Compact 1-line aligned Account Totals (Option 1: Last mo only in Details)
  assert.ok(!html.includes('id="budgetAccountsHint"'), 'Removed #budgetAccountsHint should not exist in index.html');
  assert.ok(!css.includes('.budget-account-sub'), 'Removed .budget-account-sub CSS should not remain');
  assert.ok(!css.includes('.budget-account-tile-top'), 'Removed .budget-account-tile-top CSS should not remain');
  assert.ok(css.includes('.budget-account-head') && css.includes('.budget-account-cols'), 'Expected aligned Account Totals header/column CSS');

  const atPrevBudgets = CPL.state.budgets;
  const atPrevMonth = CPL.state.budgetMonth;
  const atPrevViewMode = CPL.state.settings.budgetViewMode;
  const atPrevCollapsed = CPL.state.settings.budgetAccountsCollapsed;
  const atPrevMonths = CPL.state.months;

  CPL.state.budgetMonth = '2026-12';
  CPL.state.settings.budgetAccountsCollapsed = false;
  CPL.state.settings.budgetViewMode = 'standard';
  CPL.state.months = [{ ym: '2026-12', incomeCents: 400000, prevBalancesCents: {} }];
  const atSub = CPL.db.getSubcategoriesForCat(CPL.state.categories[0].id)[0];
  const atAcc = CPL.state.accounts[0];
  CPL.state.budgets = [
    CPL.db.sanitizeBudget({
      id: 'bud_at_1',
      subcategoryId: atSub.id,
      name: 'Account Totals Item',
      accountId: atAcc.id,
      allocType: 'fixed',
      allocPeriod: 'month',
      allocCents: 100000,
      defaultPrevCents: 25000,
      sortOrder: 0
    })
  ];
  CPL.db.rebuildIndexes();
  CPL.budget.renderBudgetAccounts();
  const atStdHtml = elements.budgetAccountsGrid.innerHTML;
  assert.ok(atStdHtml.includes('budget-account-head') && atStdHtml.includes('<span>Account</span>') && atStdHtml.includes('<span>Monthly</span>') && atStdHtml.includes('<span>Live</span>'), 'Standard Account Totals must render Account, Monthly, and Live column headers');
  assert.ok(!atStdHtml.includes('Last mo') && !atStdHtml.includes('budget-account-prev'), 'Standard Account Totals must omit Last mo column');
  assert.strictEqual(elements.budgetAccountsGrid.classList.contains('has-last-mo'), false, 'Standard Account Totals grid must not set has-last-mo');
  assert.ok(atStdHtml.includes('budget-account-pct') && atStdHtml.includes('25%'), 'Standard Account Totals must show % of income');

  const detailsBtnTarget = {
    dataset: { budgetView: 'details' },
    closest: (sel) => (sel === '.seg-btn' ? detailsBtnTarget : null)
  };
  for (const fn of elements.budgetViewModeControl.listeners.click || []) await fn({ target: detailsBtnTarget });
  const atDetHtml = elements.budgetAccountsGrid.innerHTML;
  assert.strictEqual(elements.budgetAccountsGrid.classList.contains('has-last-mo'), true, 'Details Account Totals grid must set has-last-mo');
  assert.ok(atDetHtml.includes('<span>Last mo</span>') && atDetHtml.includes('budget-account-prev') && atDetHtml.includes('$250.00'), 'Details Account Totals must show Last mo column');

  const minimalBtnTarget = {
    dataset: { budgetView: 'minimal' },
    closest: (sel) => (sel === '.seg-btn' ? minimalBtnTarget : null)
  };
  for (const fn of elements.budgetViewModeControl.listeners.click || []) await fn({ target: minimalBtnTarget });
  const atMinHtml = elements.budgetAccountsGrid.innerHTML;
  assert.strictEqual(elements.budgetAccountsGrid.classList.contains('has-last-mo'), false, 'Minimal Account Totals grid must clear has-last-mo');
  assert.ok(!atMinHtml.includes('Last mo') && !atMinHtml.includes('budget-account-prev'), 'Minimal Account Totals must omit Last mo column');
  assert.ok(!atMinHtml.includes('budget-account-pct'), 'Minimal Account Totals must omit % of income');

  CPL.state.budgets = atPrevBudgets;
  CPL.state.budgetMonth = atPrevMonth;
  CPL.state.settings.budgetViewMode = atPrevViewMode;
  CPL.state.settings.budgetAccountsCollapsed = atPrevCollapsed;
  CPL.state.months = atPrevMonths;
  CPL.db.rebuildIndexes();
  console.log('✓ v2.24.8 Compact 1-line Account Totals (Option 1) passed');

  // 8. v2.24.9 Inline % of income beside /mo & description spanning up to Live column
  assert.ok(/\.budget-row-top\s*\{[^}]*display:\s*grid/.test(css), '.budget-row-top must use display: grid');
  assert.ok(/\.budget-row-top\s*>\s*\.budget-row-desc\s*\{[^}]*grid-column:\s*1\s*\/\s*3/.test(css), '.budget-row-top > .budget-row-desc must span grid-column: 1 / 3');
  assert.ok(/\.budget-row-live-col\s*\{[^}]*grid-column:\s*3[^}]*grid-row:\s*1\s*\/\s*span\s*2/.test(css), '.budget-row-live-col must occupy column 3 across rows 1-2');
  assert.ok(!/\.budget-row-alloc-col\s*\{[^}]*flex-direction:\s*column/.test(css), '.budget-row-alloc-col must render inline rather than stacked');
  assert.ok(!css.includes('.budget-row-main'), 'Unused .budget-row-main CSS should be removed');

  const blPrevBudgets = CPL.state.budgets;
  const blPrevMonth = CPL.state.budgetMonth;
  const blPrevViewMode = CPL.state.settings.budgetViewMode;
  const blPrevHideZero = CPL.state.budgetHideZero;
  const blPrevOnlyHl = CPL.state.budgetOnlyHighlighted;
  const blPrevMonths = CPL.state.months;
  const blPrevCollapsedCats = new Set(CPL.state.budgetCollapsedCatIds);

  CPL.state.budgetMonth = '2026-12';
  CPL.state.settings.budgetViewMode = 'descriptions';
  CPL.state.budgetHideZero = false;
  CPL.state.budgetOnlyHighlighted = false;
  CPL.state.budgetCollapsedCatIds.clear();
  CPL.state.months = [{ ym: '2026-12', incomeCents: 400000, prevBalancesCents: {} }];
  const blSub = CPL.db.getSubcategoriesForCat(CPL.state.categories[0].id)[0];
  const blAcc = CPL.state.accounts[0];
  CPL.state.budgets = [
    CPL.db.sanitizeBudget({
      id: 'bud_bl_1',
      subcategoryId: blSub.id,
      name: 'Wide Desc Item',
      description: 'Full width description up to the live balance column',
      accountId: blAcc.id,
      allocType: 'fixed',
      allocPeriod: 'month',
      allocCents: 100000,
      defaultPrevCents: 0,
      sortOrder: 0
    })
  ];
  CPL.db.rebuildIndexes();
  CPL.budget.renderBudgetList();
  const blHtml = elements.budgetListContainer.innerHTML;
  const blItemStart = blHtml.lastIndexOf('<div class="budget-item-block">', blHtml.indexOf('data-budget-id="bud_bl_1"'));
  const blRow = sliceBudgetBlock(blHtml, blItemStart + 1);
  assert.ok(!blRow.includes('budget-row-main'), 'Flattened .budget-row-top must not render .budget-row-main');
  assert.ok(blHtml.includes('<div class="budget-col-head"') && blHtml.includes('<div class="budget-row-figures">'), 'Column header must retain .budget-row-figures');
  const blTitleIdx = blRow.indexOf('class="budget-row-title"');
  const blAllocIdx = blRow.indexOf('class="budget-row-alloc-col tabular"');
  const blMoIdx = blRow.indexOf('/mo');
  const blPctIdx = blRow.indexOf('class="budget-row-alloc-pct"');
  const blLiveIdx = blRow.indexOf('class="budget-row-live-col"');
  const blDescIdx = blRow.indexOf('class="budget-row-desc"');
  assert.ok(blTitleIdx >= 0 && blAllocIdx > blTitleIdx && blMoIdx > blAllocIdx && blPctIdx > blMoIdx && blLiveIdx > blPctIdx && blDescIdx > blLiveIdx, 'Flattened .budget-row-top must order title, alloc (/mo then %), live-col, then desc');

  CPL.state.budgets = blPrevBudgets;
  CPL.state.budgetMonth = blPrevMonth;
  CPL.state.settings.budgetViewMode = blPrevViewMode;
  CPL.state.budgetHideZero = blPrevHideZero;
  CPL.state.budgetOnlyHighlighted = blPrevOnlyHl;
  CPL.state.months = blPrevMonths;
  CPL.state.budgetCollapsedCatIds = blPrevCollapsedCats;
  CPL.db.rebuildIndexes();
  console.log('✓ v2.24.9 Inline % of income & full-width description layout passed');

  console.log('\nAll Clear Path Ledger tests passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
